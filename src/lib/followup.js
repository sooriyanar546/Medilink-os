import { HttpError } from '@/lib/http';
import { clinicDateString, addDays, clinicInstant, isValidDateStr } from '@/lib/time';

/** Resolve a follow-up request ({followUpDays} or {followUpDate:'YYYY-MM-DD'} or null to clear). */
export function resolveFollowUp({ followUpDays, followUpDate }) {
  if (followUpDays !== undefined && followUpDays !== null && followUpDays !== '') {
    const n = Number(followUpDays);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new HttpError(400, 'Follow-up must be 1–365 days from today.');
    return clinicInstant(addDays(clinicDateString(), n), '00:00');
  }
  if (followUpDate === null) return null;
  if (followUpDate !== undefined) {
    if (!isValidDateStr(followUpDate) || followUpDate <= clinicDateString()) throw new HttpError(400, 'Follow-up date must be a future date (YYYY-MM-DD).');
    return clinicInstant(followUpDate, '00:00');
  }
  return undefined; // not provided
}
