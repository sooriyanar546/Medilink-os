import crypto from 'crypto';
import prisma from '@/lib/prisma';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError, ALL_ROLES } from '@/lib/http';
import { resolveActingPatientId } from '@/lib/access';
import { freeSlots, checkBookableDate, BOOKED } from '@/lib/slots';
import { clinicDateString, clinicDayBounds, isValidDateStr } from '@/lib/time';

const TYPES = ['OPD', 'FOLLOWUP', 'TELECONSULT'];
const MAX_ACTIVE_PER_PATIENT = 10;

/** The patient ids this PATIENT session may act for: own + dependents. */
async function familyIds(session) {
  const own = session.user.patientId;
  if (!own) return [];
  const links = await prisma.familyLink.findMany({ where: { guardianPatientId: own }, select: { dependentPatientId: true } });
  return [own, ...links.map((l) => l.dependentPatientId)];
}

// GET /api/appointments?status=&upcoming=1&date=YYYY-MM-DD&patientId=
//   PATIENT: own + dependents' appointments (each with the patient's name)
//   DOCTOR : their own schedule        NURSE/ADMIN: everything (use ?date=)
export const GET = guarded(['PATIENT', 'DOCTOR', 'NURSE', 'ADMIN'], async (request, session) => {
  const sp = new URL(request.url).searchParams;
  const role = (session.user.role || '').toUpperCase();
  const where = {};

  if (role === 'PATIENT') {
    const ids = await familyIds(session);
    const wanted = sp.get('patientId');
    if (wanted) { if (!ids.includes(wanted)) return fail('Forbidden: that profile is not linked to your account.', 403); where.patientId = wanted; }
    else where.patientId = { in: ids };
  } else if (role === 'DOCTOR') {
    where.doctorId = session.user.doctorId;
  } else if (sp.get('doctorId')) where.doctorId = sp.get('doctorId');

  const status = sp.get('status');
  if (status) where.status = status;
  if (sp.get('upcoming') === '1') { where.scheduledAt = { gte: new Date(Date.now() - 30 * 60 * 1000) }; where.status = { in: ['PENDING', 'CONFIRMED', 'CHECKED_IN'] }; }
  const date = sp.get('date');
  if (date) { if (!isValidDateStr(date)) return fail('Invalid date', 400); const [s, en] = clinicDayBounds(date); where.scheduledAt = { gte: s, lt: en }; }

  const rows = await prisma.appointment.findMany({
    where, orderBy: { scheduledAt: 'asc' }, take: 200,
    include: { doctor: { select: { id: true, name: true, specialization: true } }, patient: { select: { id: true, name: true, phone: true } } },
  });
  // The QR token is the patient's secret for check-in: only the patient ever receives it.
  return ok(role === 'PATIENT' ? rows : rows.map((a) => ({ ...a, qrToken: undefined })));
});

// POST /api/appointments — book a slot. body: { doctorId, scheduledAt (ISO), type?, chiefComplaint?, patientId? }
export const POST = guarded(['PATIENT', 'NURSE', 'ADMIN'], async (request, session) => {
  const body = await readBody(request);
  const role = (session.user.role || '').toUpperCase();
  const type = TYPES.includes(body.type) ? body.type : 'OPD';
  const when = new Date(body.scheduledAt);
  if (!body.doctorId || Number.isNaN(when.getTime())) return fail('doctorId and a valid scheduledAt are required', 400);

  let patientId = body.patientId;
  if (role === 'PATIENT') {
    const r = await resolveActingPatientId(session, body.patientId);
    if (r.error) return fail(r.error, r.status);
    patientId = r.patientId;
  } else if (!patientId) return fail('patientId is required', 400);

  const doctor = await prisma.doctor.findUnique({ where: { id: body.doctorId } });
  if (!doctor) return fail('Doctor not found', 404);
  if (type === 'TELECONSULT' && !doctor.teleconsultEnabled) return fail('This doctor is not offering teleconsultation right now.', 409);

  const dateStr = clinicDateString(when);
  const dateErr = checkBookableDate(dateStr);
  if (dateErr) return fail(dateErr, 400);

  // The requested time must be a real, free slot for this doctor — never trust a free-form time.
  const { slots, reason } = await freeSlots(prisma, doctor, dateStr);
  if (!slots.some((s) => s.getTime() === when.getTime())) {
    return fail(reason || 'That time is not available. Please pick another slot.', 409);
  }

  const active = await prisma.appointment.count({ where: { patientId, status: { in: BOOKED }, scheduledAt: { gte: new Date() } } });
  if (active >= MAX_ACTIVE_PER_PATIENT) return fail(`You already have ${MAX_ACTIVE_PER_PATIENT} upcoming appointments.`, 409);
  const clash = await prisma.appointment.findFirst({ where: { patientId, scheduledAt: when, status: { in: BOOKED } }, select: { id: true } });
  if (clash) return fail('This patient already has an appointment at that time.', 409);

  // The partial unique index (doctor + time) is the final guard against two people taking the same slot.
  const appt = await prisma.appointment.create({
    data: {
      patientId, doctorId: doctor.id, scheduledAt: when, type, status: 'CONFIRMED',
      department: doctor.department,
      chiefComplaint: typeof body.chiefComplaint === 'string' ? body.chiefComplaint.trim().slice(0, 300) || null : null,
      durationMinutes: 15, qrToken: crypto.randomBytes(24).toString('hex'),
    },
    include: { doctor: { select: { id: true, name: true, specialization: true } }, patient: { select: { id: true, name: true } } },
  });
  await logAudit(session.user.id, session.user.name || 'User', role, 'APPOINTMENT_BOOKED', patientId, { appointmentId: appt.id, doctorId: doctor.id, at: when.toISOString(), type });
  return ok(appt, 201);
});
