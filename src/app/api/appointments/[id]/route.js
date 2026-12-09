import prisma from '@/lib/prisma';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError } from '@/lib/http';
import { freeSlots, checkBookableDate } from '@/lib/slots';
import { clinicDateString } from '@/lib/time';

// PATCH /api/appointments/[id]  body: { action: 'CANCEL', reason? } | { action: 'RESCHEDULE', scheduledAt }
// PATIENT: own or a dependent's.  DOCTOR: own schedule.  NURSE/ADMIN: any.
export const PATCH = guarded(['PATIENT', 'DOCTOR', 'NURSE', 'ADMIN'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const body = await readBody(request);
  const role = (session.user.role || '').toUpperCase();

  const appt = await prisma.appointment.findUnique({ where: { id }, include: { doctor: true } });
  if (!appt) throw new HttpError(404, 'Appointment not found');

  if (role === 'PATIENT') {
    const own = session.user.patientId;
    const dep = appt.patientId !== own && (await prisma.familyLink.findUnique({
      where: { guardianPatientId_dependentPatientId: { guardianPatientId: own, dependentPatientId: appt.patientId } }, select: { id: true } }));
    if (appt.patientId !== own && !dep) throw new HttpError(403, 'Forbidden');
  }
  if (role === 'DOCTOR' && appt.doctorId !== session.user.doctorId) throw new HttpError(403, 'Forbidden');
  if (!['PENDING', 'CONFIRMED'].includes(appt.status)) throw new HttpError(409, `A ${appt.status.toLowerCase().replace('_', ' ')} appointment cannot be changed.`);

  if (body.action === 'CANCEL') {
    const updated = await prisma.appointment.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : null } });
    await logAudit(session.user.id, session.user.name || 'User', role, 'APPOINTMENT_CANCELLED', appt.patientId, { appointmentId: id });
    return ok({ success: true, appointment: updated });
  }

  if (body.action === 'RESCHEDULE') {
    const when = new Date(body.scheduledAt);
    if (Number.isNaN(when.getTime())) return fail('A valid scheduledAt is required', 400);
    const dateStr = clinicDateString(when);
    const dateErr = checkBookableDate(dateStr);
    if (dateErr) return fail(dateErr, 400);
    const { slots, reason } = await freeSlots(prisma, appt.doctor, dateStr);
    if (!slots.some((s) => s.getTime() === when.getTime())) return fail(reason || 'That time is not available.', 409);
    const updated = await prisma.appointment.update({ where: { id }, data: { scheduledAt: when, status: 'CONFIRMED' } }); // keeps the same QR token
    await logAudit(session.user.id, session.user.name || 'User', role, 'APPOINTMENT_RESCHEDULED', appt.patientId, { appointmentId: id, from: appt.scheduledAt, to: when.toISOString() });
    return ok({ success: true, appointment: updated });
  }
  return fail("action must be 'CANCEL' or 'RESCHEDULE'", 400);
});
