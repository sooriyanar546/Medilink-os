import prisma from '@/lib/prisma';
import { guarded, ok, fail, ALL_ROLES } from '@/lib/http';
import { freeSlots, checkBookableDate } from '@/lib/slots';
import { clinicTimeString } from '@/lib/time';

// GET /api/appointments/slots?doctorId=&date=YYYY-MM-DD — free slots (clinic time)
export const GET = guarded(ALL_ROLES, async (request) => {
  const sp = new URL(request.url).searchParams;
  const doctorId = sp.get('doctorId'); const date = sp.get('date');
  if (!doctorId || !date) return fail('doctorId and date are required', 400);
  const e = checkBookableDate(date); if (e) return fail(e, 400);
  const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } });
  if (!doctor) return fail('Doctor not found', 404);
  const { slots, reason, schedule } = await freeSlots(prisma, doctor, date);
  return ok({
    date, reason, teleconsultEnabled: doctor.teleconsultEnabled,
    slotMinutes: schedule?.slotDurationMinutes ?? null,
    slots: slots.map((s) => ({ at: s.toISOString(), label: clinicTimeString(s) })),
  });
});
