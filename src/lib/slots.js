/**
 * lib/slots.js — appointment slot generation (clinic time).
 */
import { clinicInstant, clinicDayBounds, clinicDateString, dayOfWeekOf, isValidDateStr, addDays } from '@/lib/time';

export const MAX_DAYS_AHEAD = 30;
const BOOKED = ['PENDING', 'CONFIRMED', 'CHECKED_IN'];

/** All slot start instants for a schedule row on a calendar date. */
export function generateSlots(schedule, dateStr) {
  if (!schedule || !schedule.isActive) return [];
  const [sh, sm] = schedule.startTime.split(':').map(Number);
  const [eh, em] = schedule.endTime.split(':').map(Number);
  const step = schedule.slotDurationMinutes;
  const slots = [];
  for (let t = sh * 60 + sm; t + step <= eh * 60 + em; t += step) {
    const hh = String(Math.floor(t / 60)).padStart(2, '0');
    const mm = String(t % 60).padStart(2, '0');
    slots.push(clinicInstant(dateStr, `${hh}:${mm}`));
  }
  return slots;
}

/** Validate a bookable date: well-formed, not in the past, within the booking window. */
export function checkBookableDate(dateStr) {
  if (!isValidDateStr(dateStr)) return 'Invalid date';
  const today = clinicDateString();
  if (dateStr < today) return 'That date has passed';
  if (dateStr > addDays(today, MAX_DAYS_AHEAD)) return `Bookings open up to ${MAX_DAYS_AHEAD} days ahead`;
  return null;
}

/**
 * Free slots for a doctor on a date: schedule slots, minus booked ones, minus past ones
 * (today only), and none on a day the doctor is on an emergency break.
 */
export async function freeSlots(prisma, doctor, dateStr) {
  const schedule = await prisma.doctorSchedule.findUnique({
    where: { doctorId_dayOfWeek: { doctorId: doctor.id, dayOfWeek: dayOfWeekOf(dateStr) } },
  });
  if (!schedule || !schedule.isActive) return { slots: [], schedule: null, reason: 'Not available this day' };
  if (doctor.isOnBreak && dateStr === clinicDateString()) return { slots: [], schedule, reason: 'Doctor is on a break today' };

  const all = generateSlots(schedule, dateStr);
  const [start, end] = clinicDayBounds(dateStr);
  const taken = await prisma.appointment.findMany({
    where: { doctorId: doctor.id, scheduledAt: { gte: start, lt: end }, status: { in: BOOKED } },
    select: { scheduledAt: true },
  });
  const takenSet = new Set(taken.map((a) => a.scheduledAt.getTime()));
  const now = Date.now();
  return {
    slots: all.filter((s) => !takenSet.has(s.getTime()) && s.getTime() > now),
    schedule,
    reason: null,
  };
}

export { BOOKED };
