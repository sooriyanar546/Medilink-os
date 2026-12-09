import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { createQueuedVisit, AlreadyQueuedError } from '@/lib/queue';
import { notify } from '@/lib/pusher';
import { channels, events } from '@/lib/channels';
import { clinicDateString } from '@/lib/time';

const VISIT_TYPES = ['NEW', 'FOLLOWUP', 'EMERGENCY', 'TELECONSULT'];

// GET /api/visits — the live OPD queue.
// Doctors see only their own queue; Admin/Nurse see all. Patients cannot read the queue
// (they use /api/patient/queue, which returns only their own token).
export const GET = guarded(['ADMIN', 'NURSE', 'DOCTOR'], async (request, session) => {
  const { searchParams } = new URL(request.url);
  const role = (session.user.role || '').toUpperCase();

  let doctorId = searchParams.get('doctorId');
  if (role === 'DOCTOR') {
    if (!session.user.doctorId) return fail('Doctor profile not linked to this account.', 400);
    doctorId = session.user.doctorId; // ignore any client-supplied value
  }
  const status = searchParams.get('status');
  const today = searchParams.get('today') === '1';

  const visits = await withRLSContext(session, (tx) =>
    tx.visit.findMany({
      where: {
        ...(doctorId && { doctorId }),
        ...(status ? { status } : { status: { in: ['WAITING', 'CONSULTING'] } }),
        ...(today && { tokenDay: clinicDateString() }),
      },
      include: {
        patient: { select: { id: true, name: true, phone: true, bloodGroup: true, dob: true, gender: true, knownAllergies: true, chronicConditions: true } },
        doctor: { select: { id: true, name: true, specialization: true, isOnBreak: true } },
      },
      orderBy: [{ queuePosition: 'asc' }],
    })
  );
  return ok(visits);
});

// POST /api/visits — front-desk check-in. Only Nurse/Admin; patients cannot self-inject.
export const POST = guarded(['ADMIN', 'NURSE'], async (request, session) => {
  const { patientId, doctorId, reason, isCritical, visitType = 'NEW' } = await readBody(request);
  if (!patientId || !doctorId) return fail('patientId and doctorId are required', 400);
  if (!VISIT_TYPES.includes(visitType)) return fail(`visitType must be one of ${VISIT_TYPES.join(', ')}`, 400);

  let visit;
  try {
    visit = await createQueuedVisit(session, {
      patientId, doctorId, visitType,
      reason: typeof reason === 'string' ? reason.trim().slice(0, 300) : null,
      isCritical: isCritical === true,
    });
  } catch (e) {
    if (e instanceof AlreadyQueuedError) {
      return fail('This patient is already in that doctor\'s queue.', 409, { visitId: e.visit.id, tokenNumber: e.visit.tokenNumber });
    }
    throw e;
  }

  await logAudit(session.user.id, session.user.name || 'Staff', (session.user.role || '').toUpperCase(),
    'PATIENT_CHECKED_IN', patientId,
    { visitId: visit.id, doctorId, token: visit.tokenNumber, visitType, urgent: visit.isCritical });
  await notify(channels.queue(), events.QUEUE_UPDATED, { doctorId, visitId: visit.id });
  return ok(visit, 201);
});
