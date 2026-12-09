import prisma from '@/lib/prisma';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { notify } from '@/lib/pusher';
import { channels, events } from '@/lib/channels';

// PATCH /api/doctor/status — emergency break, teleconsultation availability (doctor); fee (admin)
export const PATCH = guarded(['DOCTOR', 'ADMIN'], async (request, session) => {
  const body = await readBody(request);
  const role = (session.user.role || '').toUpperCase();
  const doctorId = role === 'DOCTOR' ? session.user.doctorId : body.doctorId;
  if (!doctorId) return fail('doctorId is required', 400);

  const data = {};
  if (typeof body.isOnBreak === 'boolean') data.isOnBreak = body.isOnBreak;
  if (typeof body.teleconsultEnabled === 'boolean') data.teleconsultEnabled = body.teleconsultEnabled;
  if (body.consultationFee !== undefined) {
    if (role !== 'ADMIN') return fail('Only an administrator can change the consultation fee.', 403);
    const fee = Number(body.consultationFee);
    if (!Number.isFinite(fee) || fee < 0 || fee > 100000) return fail('Fee must be between 0 and 100000.', 400);
    data.consultationFee = fee;
  }
  if (!Object.keys(data).length) return fail('Nothing to update.', 400);

  const doctor = await prisma.doctor.update({ where: { id: doctorId }, data, select: { id: true, name: true, isOnBreak: true, teleconsultEnabled: true, consultationFee: true } });
  await logAudit(session.user.id, session.user.name || 'User', role, 'DOCTOR_STATUS_CHANGED', null, { doctorId, ...data });
  await notify(channels.queue(), events.QUEUE_UPDATED, { doctorId, statusChanged: true });
  return ok({ success: true, doctor });
});
