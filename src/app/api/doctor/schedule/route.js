import prisma from '@/lib/prisma';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError, ALL_ROLES } from '@/lib/http';
import { isValidTimeStr, clinicDateString, clinicInstant } from '@/lib/time';
import { generateSlots } from '@/lib/slots';

const SLOT_CHOICES = [5, 10, 15, 20, 30, 45, 60];

// GET /api/doctor/schedule?doctorId=  — weekly hours (a doctor defaults to their own)
export const GET = guarded(ALL_ROLES, async (request, session) => {
  let doctorId = new URL(request.url).searchParams.get('doctorId');
  if (!doctorId && (session.user.role || '').toUpperCase() === 'DOCTOR') doctorId = session.user.doctorId;
  if (!doctorId) return fail('doctorId is required', 400);
  const doctor = await prisma.doctor.findUnique({
    where: { id: doctorId },
    select: { id: true, name: true, isOnBreak: true, teleconsultEnabled: true, consultationFee: true, schedules: { orderBy: { dayOfWeek: 'asc' } } },
  });
  if (!doctor) return fail('Doctor not found', 404);
  // Always return all 7 days so the editor can render a full week.
  const byDay = new Map(doctor.schedules.map((s) => [s.dayOfWeek, s]));
  const week = [0, 1, 2, 3, 4, 5, 6].map((d) => byDay.get(d) || { dayOfWeek: d, isActive: false, startTime: '09:00', endTime: '13:00', slotDurationMinutes: 15 });
  return ok({ doctor: { id: doctor.id, name: doctor.name, isOnBreak: doctor.isOnBreak, teleconsultEnabled: doctor.teleconsultEnabled, consultationFee: doctor.consultationFee }, week });
});

// PUT /api/doctor/schedule — save the whole week. body: { doctorId? (admin), days: [{dayOfWeek,isActive,startTime,endTime,slotDurationMinutes}] }
export const PUT = guarded(['DOCTOR', 'ADMIN'], async (request, session) => {
  const body = await readBody(request);
  const role = (session.user.role || '').toUpperCase();
  const doctorId = role === 'DOCTOR' ? session.user.doctorId : body.doctorId;
  if (!doctorId) return fail('doctorId is required', 400);
  if (!Array.isArray(body.days) || body.days.length === 0 || body.days.length > 7) return fail('days must list 1–7 days', 400);

  const rows = body.days.map((d) => {
    const dayOfWeek = Number(d.dayOfWeek);
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) throw new HttpError(400, 'dayOfWeek must be 0 (Sun) – 6 (Sat)');
    const isActive = d.isActive === true;
    const slotDurationMinutes = Number(d.slotDurationMinutes ?? 15);
    if (isActive) {
      if (!isValidTimeStr(d.startTime) || !isValidTimeStr(d.endTime)) throw new HttpError(400, 'Times must be HH:mm (24-hour).');
      if (d.startTime >= d.endTime) throw new HttpError(400, 'Closing time must be after opening time.');
      if (!SLOT_CHOICES.includes(slotDurationMinutes)) throw new HttpError(400, `Slot length must be one of ${SLOT_CHOICES.join(', ')} minutes.`);
      const [sh, sm] = d.startTime.split(':').map(Number); const [eh, em] = d.endTime.split(':').map(Number);
      if ((eh * 60 + em) - (sh * 60 + sm) < slotDurationMinutes) throw new HttpError(400, 'The working window is shorter than one slot.');
    }
    return { dayOfWeek, isActive, startTime: isValidTimeStr(d.startTime) ? d.startTime : '09:00', endTime: isValidTimeStr(d.endTime) ? d.endTime : '13:00', slotDurationMinutes: SLOT_CHOICES.includes(slotDurationMinutes) ? slotDurationMinutes : 15 };
  });
  if (new Set(rows.map((r) => r.dayOfWeek)).size !== rows.length) return fail('Each day may appear only once.', 400);

  await prisma.$transaction(rows.map((r) => prisma.doctorSchedule.upsert({
    where: { doctorId_dayOfWeek: { doctorId, dayOfWeek: r.dayOfWeek } },
    create: { doctorId, ...r }, update: r,
  })));

  // Warn about already-booked future appointments that no longer match the new hours.
  const today = clinicDateString();
  const future = await prisma.appointment.findMany({
    where: { doctorId, status: { in: ['PENDING', 'CONFIRMED'] }, scheduledAt: { gte: clinicInstant(today, '00:00') } },
    select: { id: true, scheduledAt: true },
  });
  const sched = await prisma.doctorSchedule.findMany({ where: { doctorId } });
  const sBy = new Map(sched.map((s) => [s.dayOfWeek, s]));
  const orphaned = future.filter((a) => {
    const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.CLINIC_TZ || 'Asia/Kolkata' }).format(a.scheduledAt);
    const dow = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    return !generateSlots(sBy.get(dow), dateStr).some((s) => s.getTime() === a.scheduledAt.getTime());
  }).length;

  await logAudit(session.user.id, session.user.name || 'User', role, 'DOCTOR_SCHEDULE_UPDATED', null, { doctorId, orphanedAppointments: orphaned });
  return ok({ success: true, orphanedAppointments: orphaned });
});
