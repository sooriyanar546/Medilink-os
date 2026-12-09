import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, HttpError } from '@/lib/http';
import { doctorOwnsVisit } from '@/lib/access';
import { waitedMinutes } from '@/lib/queue';
import { notify } from '@/lib/pusher';
import { channels, events } from '@/lib/channels';

// PATCH /api/visits/[id]/call — "Call Next": move a WAITING patient into the consulting room.
// A doctor can only have one patient in consultation (enforced here AND by a unique index).
export const PATCH = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;

  const visit = await withRLSContext(session, async (tx) => {
    const v = await tx.visit.findUnique({ where: { id } });
    if (!v) throw new HttpError(404, 'Visit not found');
    if (!doctorOwnsVisit(session, v)) throw new HttpError(403, 'This patient is in another doctor\'s queue.');
    if (v.status !== 'WAITING') throw new HttpError(409, `Patient is already ${v.status.toLowerCase()}.`);

    const current = await tx.visit.findFirst({ where: { doctorId: v.doctorId, status: 'CONSULTING' }, select: { id: true } });
    if (current) throw new HttpError(409, 'Finish the current consultation before calling the next patient.', { currentVisitId: current.id });

    const now = new Date();
    return tx.visit.update({
      where: { id },
      data: { status: 'CONSULTING', consultedAt: now, waitTime: waitedMinutes(v.checkInAt, now) },
      include: { patient: { select: { id: true, name: true } } },
    });
  });

  await logAudit(session.user.id, session.user.name || 'Doctor', 'DOCTOR', 'PATIENT_CALLED', visit.patientId,
    { visitId: id, token: visit.tokenNumber, waitedMinutes: visit.waitTime });
  await notify(channels.queue(), events.QUEUE_UPDATED, { doctorId: visit.doctorId, calledVisitId: id });
  await notify(channels.patient(visit.patientId), 'patient-called', { visitId: id, tokenNumber: visit.tokenNumber });
  return ok({ success: true, visit });
});
