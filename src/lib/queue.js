/**
 * lib/queue.js — OPD queue: daily per-doctor tokens, ordering, wait estimates.
 */
import { withRLSContext } from '@/lib/rlsContext';
import { clinicDateString } from '@/lib/time';

export class AlreadyQueuedError extends Error {
  constructor(visit) { super('Patient is already in this doctor\'s queue.'); this.visit = visit; }
}

const ACTIVE = ['WAITING', 'CONSULTING'];

/**
 * Check a patient in. Token numbers restart at 1 each clinic day, per doctor,
 * and are guarded by a UNIQUE (doctorId, tokenDay, tokenNumber) index: two
 * concurrent check-ins can never receive the same token — the loser retries.
 *
 * Emergency / critical patients go to the FRONT of the waiting list (never ahead
 * of the patient currently in consultation).
 */
export async function createQueuedVisit(session, { patientId, doctorId, reason, isCritical = false, visitType = 'NEW' }) {
  const day = clinicDateString();
  const urgent = isCritical || visitType === 'EMERGENCY';

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await withRLSContext(session, async (tx) => {
        const existing = await tx.visit.findFirst({
          where: { patientId, doctorId, status: { in: ACTIVE } },
          select: { id: true, tokenNumber: true },
        });
        if (existing) throw new AlreadyQueuedError(existing);

        const lastToken = await tx.visit.aggregate({
          where: { doctorId, tokenDay: day }, _max: { tokenNumber: true },
        });
        let position;
        if (urgent) {
          const front = await tx.visit.aggregate({
            where: { doctorId, status: 'WAITING' }, _min: { queuePosition: true },
          });
          position = (front._min.queuePosition ?? 1) - 1;
        } else {
          const back = await tx.visit.aggregate({
            where: { doctorId, status: { in: ACTIVE } }, _max: { queuePosition: true },
          });
          position = (back._max.queuePosition ?? 0) + 1;
        }
        return tx.visit.create({
          data: {
            patientId, doctorId, reason: reason || null, isCritical: urgent, visitType,
            tokenDay: day, tokenNumber: (lastToken._max.tokenNumber ?? 0) + 1,
            queuePosition: position, status: 'WAITING',
          },
          include: {
            patient: { select: { id: true, name: true } },
            doctor: { select: { id: true, name: true, specialization: true } },
          },
        });
      });
    } catch (e) {
      if (e instanceof AlreadyQueuedError) throw e;
      if (e?.code === 'P2002' && attempt < 3) continue; // token race — retry
      throw e;
    }
  }
}

/** Average consultation length (minutes) from the doctor's recent completed visits. */
export async function averageConsultMinutes(tx, doctorId) {
  const done = await tx.visit.findMany({
    where: { doctorId, status: 'COMPLETED', consultedAt: { not: null }, completedAt: { not: null } },
    orderBy: { completedAt: 'desc' }, take: 20,
    select: { consultedAt: true, completedAt: true },
  });
  const mins = done
    .map((v) => (v.completedAt - v.consultedAt) / 60000)
    .filter((m) => m >= 1 && m <= 90);
  if (!mins.length) return 10;
  const avg = mins.reduce((a, b) => a + b, 0) / mins.length;
  return Math.min(45, Math.max(3, Math.round(avg)));
}

/** Minutes between check-in and being called (the patient's real wait). */
export function waitedMinutes(checkInAt, calledAt) {
  return Math.max(0, Math.round((new Date(calledAt) - new Date(checkInAt)) / 60000));
}

/**
 * Queue numbers a PATIENT may see about their own place in line.
 *
 * A patient's RLS context (rightly) cannot see other patients' visits, so these
 * COUNTS are computed in a read-only "system" context. The function returns only
 * a token number and counts — never names, reasons or any other patient data.
 */
export async function queueStandingFor(visit) {
  const sys = { user: { id: 'system', role: 'NURSE', patientId: '', doctorId: '' } };
  return withRLSContext(sys, async (tx) => {
    const serving = await tx.visit.findFirst({
      where: { doctorId: visit.doctorId, status: 'CONSULTING' }, select: { tokenNumber: true },
    });
    const ahead = visit.status === 'WAITING'
      ? await tx.visit.count({ where: { doctorId: visit.doctorId, status: 'WAITING', queuePosition: { lt: visit.queuePosition } } })
      : 0;
    const avg = await averageConsultMinutes(tx, visit.doctorId);
    const inRoom = visit.status === 'WAITING' && serving ? 1 : 0;
    // everyone ahead takes ~avg; the patient in the room has on average ~half left
    const eta = visit.status === 'WAITING' ? Math.round(ahead * avg + inRoom * (avg / 2)) : 0;
    return { nowServingToken: serving?.tokenNumber ?? null, patientsAhead: ahead, etaMinutes: eta, avgConsultMinutes: avg };
  });
}
