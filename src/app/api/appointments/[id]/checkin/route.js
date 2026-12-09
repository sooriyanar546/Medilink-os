import prisma from '@/lib/prisma';
import crypto from 'crypto';
import { logAudit } from '@/lib/audit';
import { guarded, ok, readBody, HttpError } from '@/lib/http';
import { createQueuedVisit, AlreadyQueuedError } from '@/lib/queue';
import { clinicDateString } from '@/lib/time';
import { notify } from '@/lib/pusher';
import { channels, events } from '@/lib/channels';

const EARLY_MINUTES = 120; // earliest check-in before the slot

const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// POST /api/appointments/[id]/checkin  body: { qrToken } | { manual: true }
// STAFF ONLY. The front desk scans the patient's QR (or taps "check in" in the list) when the
// patient physically arrives — a patient can never check themselves in from home.
export const POST = guarded(['NURSE', 'ADMIN'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const { qrToken, manual } = await readBody(request);
  const role = (session.user.role || '').toUpperCase();

  const appt = await prisma.appointment.findUnique({ where: { id }, include: { patient: { select: { id: true, name: true } }, doctor: { select: { id: true, name: true } } } });
  if (!appt) throw new HttpError(404, 'Appointment not found');
  if (!manual && !(appt.qrToken && qrToken && safeEqual(appt.qrToken, qrToken))) throw new HttpError(403, 'This QR code does not match the appointment.');

  if (appt.status === 'CHECKED_IN' && appt.visitId) {
    const v = await prisma.visit.findUnique({ where: { id: appt.visitId }, select: { id: true, tokenNumber: true } }).catch(() => null);
    return ok({ success: true, alreadyCheckedIn: true, tokenNumber: v?.tokenNumber ?? null, patientName: appt.patient.name, doctorName: appt.doctor.name });
  }
  if (!['PENDING', 'CONFIRMED'].includes(appt.status)) throw new HttpError(409, `This appointment is ${appt.status.toLowerCase().replace('_', ' ')}.`);
  if (clinicDateString(appt.scheduledAt) !== clinicDateString()) throw new HttpError(409, 'This appointment is not for today.');
  if (appt.scheduledAt.getTime() - Date.now() > EARLY_MINUTES * 60000) throw new HttpError(409, `Too early — check-in opens ${EARLY_MINUTES / 60} hours before the slot.`);

  let visit;
  try {
    visit = await createQueuedVisit(session, {
      patientId: appt.patientId, doctorId: appt.doctorId, reason: appt.chiefComplaint,
      visitType: appt.type === 'FOLLOWUP' ? 'FOLLOWUP' : appt.type === 'TELECONSULT' ? 'TELECONSULT' : 'NEW',
    });
  } catch (e) {
    if (e instanceof AlreadyQueuedError) throw new HttpError(409, 'This patient is already in the queue.', { tokenNumber: e.visit.tokenNumber });
    throw e;
  }
  await prisma.appointment.update({ where: { id }, data: { status: 'CHECKED_IN', checkedInAt: new Date(), visitId: visit.id } });

  await logAudit(session.user.id, session.user.name || 'Staff', role, 'APPOINTMENT_CHECKIN', appt.patientId, { appointmentId: id, visitId: visit.id, token: visit.tokenNumber });
  await notify(channels.queue(), events.QUEUE_UPDATED, { doctorId: appt.doctorId, visitId: visit.id });
  return ok({ success: true, tokenNumber: visit.tokenNumber, queuePosition: visit.queuePosition, patientName: appt.patient.name, doctorName: appt.doctor.name });
});
