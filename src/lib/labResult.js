import { HttpError } from '@/lib/http';
import { validateResults, flagResults, validateNarrative } from '@/lib/labs';

/** Build the stored rawData + severity from a request body (numeric results OR narrative). */
export function buildResultPayload(body, category) {
  if (category === 'RADIOLOGY' || (!Array.isArray(body.results) && (body.findings || body.impression))) {
    const n = validateNarrative(body.findings, body.impression);
    if (!n.ok) throw new HttpError(400, n.errors[0]);
    return { rawData: { type: 'NARRATIVE', findings: n.findings, impression: n.impression }, severity: body.critical === true ? 'CRITICAL' : 'NORMAL' };
  }
  const v = validateResults(body.results);
  if (!v.ok) throw new HttpError(400, v.errors[0], { errors: v.errors });
  const { rows, severity } = flagResults(v.rows);
  return { rawData: { type: 'RESULTS', results: rows }, severity };
}
