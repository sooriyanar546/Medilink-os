import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError } from '@/lib/http';
import { doctorOwnsVisit } from '@/lib/access';
import { notify } from '@/lib/pusher';
import { channels, events } from '@/lib/channels';

// PATCH /api/visits/[id]/skip
//   action = MOVE_BACK (default): patient wasn't there when called -> back of the waiting list
//   action = NO_SHOW            : remove from the queue entirely
// Works on WAITING or CONSULTING visits (e.g. "called but not present").
export const PATCH = guarded(['DOCTOR', 'NURSE', 'ADMIN'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const { action = 'MOVE_BACK', reason } = await readBody(request);
  if (!['MOVE_BACK', 'NO_SHOW'].includes(action)) return fail('action must be MOVE_BACK or NO_SHOW', 400);
  const role = (session.user.role || '').toUpperCase();

  const visit = await withRLSContext(session, async (tx) => {
    const v = await tx.visit.findUnique({ where: { id } });
    if (!v) throw new HttpError(404, 'Visit not found');
    if (role === 'DOCTOR' && !doctorOwnsVisit(session, v)) throw new HttpError(403, 'This patient is in another doctor\'s queue.');
    if (!['WAITING', 'CONSULTING'].includes(v.status)) throw new HttpError(409, `Cannot skip a ${v.status.toLowerCase()} visit.`);

    if (action === 'NO_SHOW') {
      return tx.visit.update({ where: { id }, data: { status: 'NO_SHOW' } });
    }
    const back = await tx.visit.aggregate({
      where: { doctorId: v.doctorId, status: { in: ['WAITING', 'CONSULTING'] }, id: { not: id } },
      _max: { queuePosition: true },
    });
    return tx.visit.update({
      where: { id },
      data: { status: 'WAITING', consultedAt: null, waitTime: null, queuePosition: (back._max.queuePosition ?? 0) + 1 },
    });
  });

  await logAudit(session.user.id, session.user.name || 'Staff', role,
    action === 'NO_SHOW' ? 'PATIENT_NO_SHOW' : 'PATIENT_SKIPPED', visit.patientId,
    { visitId: id, token: visit.tokenNumber, reason: typeof reason === 'string' ? reason.slice(0, 200) : null });
  await notify(channels.queue(), events.QUEUE_UPDATED, { doctorId: visit.doctorId, skippedVisitId: id });
  return ok({ success: true, visit });
});
