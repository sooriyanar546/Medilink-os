import prisma from '@/lib/prisma';
import { guarded, ok, fail } from '@/lib/http';
import { ALL_ROLES } from '@/lib/http';
import { freeSlots, checkBookableDate } from '@/lib/slots';
import { clinicTimeString } from '@/lib/time';

// GET /api/doctors?specialization=&date=YYYY-MM-DD
// Doctor directory for booking. With ?date, each doctor includes free slot count + first free time.
export const GET = guarded(ALL_ROLES, async (request) => {
  const sp = new URL(request.url).searchParams;
  const spec = (sp.get('specialization') || '').trim();
  const date = sp.get('date');
  if (date) { const e = checkBookableDate(date); if (e) return fail(e, 400); }

  const doctors = await prisma.doctor.findMany({
    where: spec ? { OR: [{ specialization: { contains: spec, mode: 'insensitive' } }, { department: { contains: spec, mode: 'insensitive' } }] } : {},
    include: { schedules: { where: { isActive: true }, select: { dayOfWeek: true, startTime: true, endTime: true, slotDurationMinutes: true } } },
    orderBy: { name: 'asc' },
  });

  const out = [];
  for (const d of doctors) {
    const row = {
      id: d.id, name: d.name, specialization: d.specialization, department: d.department,
      consultationFee: d.consultationFee, isOnBreak: d.isOnBreak, teleconsultEnabled: d.teleconsultEnabled,
      workingDays: d.schedules.map((s) => s.dayOfWeek).sort(), schedules: d.schedules,
    };
    if (date) {
      const { slots, reason } = await freeSlots(prisma, d, date);
      row.freeSlotCount = slots.length;
      row.firstFreeSlot = slots[0] ? clinicTimeString(slots[0]) : null;
      row.unavailableReason = slots.length ? null : reason || 'Fully booked';
    }
    out.push(row);
  }
  const specialties = [...new Set((await prisma.doctor.findMany({ select: { specialization: true } })).map((d) => d.specialization))].sort();
  return ok({ doctors: out, specialties });
});
