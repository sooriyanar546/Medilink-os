/**
 * lib/time.js — clinic-local (IST) date helpers.
 *
 * The server (Vercel/Docker) runs in UTC, but slots, tokens and "today" are
 * defined in clinic time. Never build slot times with `new Date('YYYY-MM-DDTHH:mm')`
 * (that is parsed in the SERVER's zone). Always go through these helpers.
 */
export const CLINIC_TZ = process.env.CLINIC_TZ || 'Asia/Kolkata';
const OFFSET = '+05:30'; // Asia/Kolkata has no DST. Change both if the clinic is elsewhere.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidDateStr(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export function isValidTimeStr(s) {
  return typeof s === 'string' && TIME_RE.test(s);
}

/** 'YYYY-MM-DD' for the given instant, in clinic time. */
export function clinicDateString(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CLINIC_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

/** Day of week (0=Sun..6=Sat) of a calendar date string. */
export function dayOfWeekOf(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

/** The exact instant for a clinic-local date + 'HH:mm'. */
export function clinicInstant(dateStr, hhmm) {
  return new Date(`${dateStr}T${hhmm}:00${OFFSET}`);
}

/** [start, end) instants covering a clinic-local calendar day. */
export function clinicDayBounds(dateStr) {
  const start = clinicInstant(dateStr, '00:00');
  return [start, new Date(start.getTime() + 24 * 60 * 60 * 1000)];
}

/** 'HH:mm' clinic-local for an instant. */
export function clinicTimeString(d) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: CLINIC_TZ, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
}

/** Add whole calendar days to a date string. */
export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
