/**
 * lib/rx.js — prescription rows: validation, patient-friendly timing, allergy safety net.
 *
 * Stored in ClinicalNote.medications (JSON). Both the new structured keys and the
 * legacy keys (dosage, duration) are written so Pharmacy / older screens keep working.
 */

export const TIMINGS = ['BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', 'EMPTY_STOMACH', 'BEDTIME', 'ANYTIME'];
export const TIMING_LABEL = {
  BEFORE_FOOD: 'Before food', AFTER_FOOD: 'After food', WITH_FOOD: 'With food',
  EMPTY_STOMACH: 'On an empty stomach', BEDTIME: 'At bedtime', ANYTIME: 'Any time',
};

// morning-afternoon-night, optional 4th = bedtime. Quantities 0–4 in half steps.
const QTY = '(?:[0-3](?:\\.5)?|4)';
const FREQ_RE = new RegExp(`^(${QTY})-(${QTY})-(${QTY})(?:-(${QTY}))?$`);

export function isValidFrequency(f) {
  if (typeof f !== 'string') return false;
  const t = f.trim().toUpperCase();
  if (t === 'SOS' || t === 'STAT') return true;
  const m = t.match(FREQ_RE);
  if (!m) return false;
  return m.slice(1).some((q) => q && parseFloat(q) > 0); // at least one dose
}

/** "1-0-1" -> [{slot:'Morning', qty:'1'}, {slot:'Night', qty:'1'}] */
export function describeSlots(frequency) {
  const t = String(frequency || '').trim().toUpperCase();
  if (t === 'SOS') return [{ slot: 'Only when needed', qty: '' }];
  if (t === 'STAT') return [{ slot: 'Immediately (once)', qty: '' }];
  const m = t.match(FREQ_RE);
  if (!m) return [];
  const names = ['Morning', 'Afternoon', 'Night', 'Bedtime'];
  return m.slice(1).map((q, i) => ({ slot: names[i], qty: q })).filter((s) => s.qty && parseFloat(s.qty) > 0);
}

export function describeMedication(med) {
  const slots = describeSlots(med.frequency);
  const when = slots.map((s) => (s.qty ? `${s.slot} (${s.qty})` : s.slot)).join(', ');
  const food = TIMING_LABEL[med.timing] || '';
  const dur = med.durationDays ? `for ${med.durationDays} day${med.durationDays === 1 ? '' : 's'}` : 'as directed';
  return [when, food, dur].filter(Boolean).join(' · ');
}

/** Validate + normalise a medication list from the doctor's editor. */
export function normalizeMedications(list) {
  const errors = [];
  if (!Array.isArray(list)) return { ok: false, errors: ['medications must be a list'], meds: [] };
  if (list.length > 20) return { ok: false, errors: ['At most 20 medicines per prescription'], meds: [] };

  const meds = list.map((raw, i) => {
    const n = i + 1;
    const drugName = String(raw?.drugName ?? '').trim();
    const strength = String(raw?.strength ?? raw?.dosage ?? '').trim().slice(0, 40);
    const form = String(raw?.form ?? '').trim().slice(0, 30);
    const frequency = String(raw?.frequency ?? '').trim().toUpperCase();
    const timing = TIMINGS.includes(raw?.timing) ? raw.timing : 'AFTER_FOOD';
    const notes = String(raw?.notes ?? '').trim().slice(0, 300);
    let durationDays = raw?.durationDays === '' || raw?.durationDays == null ? null : Number(raw.durationDays);

    if (drugName.length < 2 || drugName.length > 120) errors.push(`Medicine ${n}: name is required`);
    if (!isValidFrequency(frequency)) errors.push(`Medicine ${n}: dose pattern must look like 1-0-1 (morning-afternoon-night) or SOS`);
    if (durationDays !== null && (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 365)) {
      errors.push(`Medicine ${n}: duration must be 1–365 days`);
      durationDays = null;
    }
    return {
      drugName, strength, form, frequency, timing, durationDays, notes,
      // legacy keys read by Pharmacy / older screens
      dosage: strength,
      duration: durationDays ? `${durationDays} days` : '',
    };
  });
  return { ok: errors.length === 0, errors, meds };
}

// ── Allergy safety net ───────────────────────────────────────────────────────
// Deliberately conservative: it WARNS (and blocks signing until acknowledged).
// It is a prompt for the doctor, not a clinical decision engine.
const CLASS_MEMBERS = {
  penicillin: ['penicillin', 'amoxicillin', 'amoxycillin', 'ampicillin', 'cloxacillin', 'flucloxacillin', 'piperacillin', 'amoxiclav', 'co-amoxiclav', 'augmentin'],
  sulfa: ['sulfa', 'sulpha', 'sulfamethoxazole', 'cotrimoxazole', 'co-trimoxazole', 'sulfasalazine'],
  nsaid: ['nsaid', 'ibuprofen', 'diclofenac', 'naproxen', 'ketorolac', 'aceclofenac', 'etoricoxib', 'nimesulide', 'aspirin', 'piroxicam', 'mefenamic'],
  cephalosporin: ['cephalosporin', 'cefixime', 'cefuroxime', 'ceftriaxone', 'cefpodoxime', 'cefadroxil', 'cephalexin', 'cefotaxime'],
};

export function checkAllergies(meds, allergies) {
  const warnings = [];
  const terms = (allergies || []).map((a) => String(a).trim().toLowerCase()).filter((a) => a.length >= 3);
  if (!terms.length) return warnings;
  for (const med of meds || []) {
    const name = String(med.drugName || '').toLowerCase();
    for (const allergy of terms) {
      let hit = name.includes(allergy) || (allergy.includes(name) && name.length >= 4);
      if (!hit) {
        for (const members of Object.values(CLASS_MEMBERS)) {
          const allergyInClass = members.some((m) => allergy.includes(m) || m.includes(allergy));
          const drugInClass = members.some((m) => name.includes(m));
          if (allergyInClass && drugInClass) { hit = true; break; }
        }
      }
      if (hit) warnings.push({ drugName: med.drugName, allergy, message: `${med.drugName}: patient has a recorded allergy to "${allergy}"` });
    }
  }
  return warnings;
}
