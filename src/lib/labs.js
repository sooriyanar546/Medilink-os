/**
 * lib/labs.js — lab result flagging.
 *
 * Abnormal flags and severity come from the reference range printed with the
 * result (numeric comparison) — NEVER from an AI model. An AI may be used only
 * to write a plain-language explanation, and that text is labelled as such.
 *
 * Result row: { name, value, unit?, refLow?, refHigh?, critical? }
 */

export const CATEGORIES = ['LAB', 'RADIOLOGY'];

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function validateResults(results) {
  const errors = [];
  if (!Array.isArray(results) || results.length === 0) return { ok: false, errors: ['Enter at least one result'], rows: [] };
  if (results.length > 60) return { ok: false, errors: ['Too many result rows'], rows: [] };
  const rows = results.map((r, i) => {
    const name = String(r?.name ?? '').trim().slice(0, 80);
    const value = String(r?.value ?? '').trim().slice(0, 120);
    const unit = String(r?.unit ?? '').trim().slice(0, 30);
    const refLow = num(r?.refLow);
    const refHigh = num(r?.refHigh);
    if (!name) errors.push(`Row ${i + 1}: test name is required`);
    if (!value) errors.push(`Row ${i + 1}: value is required`);
    if (refLow !== null && refHigh !== null && refLow > refHigh) errors.push(`Row ${i + 1}: reference low is above high`);
    return { name, value, unit, refLow, refHigh, critical: r?.critical === true };
  });
  return { ok: errors.length === 0, errors, rows };
}

/** Adds `flag` ('H' | 'L' | 'N' | null) to each row. Returns { rows, severity }. */
export function flagResults(rows) {
  let anyH = false, anyL = false, anyCritical = false;
  const out = rows.map((r) => {
    const v = num(r.value);
    let flag = null;
    if (v !== null) {
      flag = 'N';
      if (r.refHigh !== null && v > r.refHigh) { flag = 'H'; anyH = true; }
      else if (r.refLow !== null && v < r.refLow) { flag = 'L'; anyL = true; }
    }
    if (r.critical) anyCritical = true;
    return { ...r, flag };
  });
  const severity = anyCritical ? 'CRITICAL' : anyH ? 'HIGH' : anyL ? 'LOW' : 'NORMAL';
  return { rows: out, severity };
}

/** Radiology / narrative reports: free-text findings, no numeric flagging. */
export function validateNarrative(findings, impression) {
  const f = String(findings ?? '').trim().slice(0, 5000);
  const i = String(impression ?? '').trim().slice(0, 2000);
  if (!f && !i) return { ok: false, errors: ['Enter findings or an impression'] };
  return { ok: true, errors: [], findings: f, impression: i };
}
