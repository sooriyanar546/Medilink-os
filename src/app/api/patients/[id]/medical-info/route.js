import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { authorizeClinicalRead, actingSession } from '@/lib/access';

const clean = (arr) => {
  if (!Array.isArray(arr)) return null;
  const out = [...new Set(arr.map((s) => (typeof s === 'string' ? s.trim().slice(0, 80) : '')).filter(Boolean))];
  return out.length > 50 ? null : out;
};

// PATCH /api/patients/[id]/medical-info — { knownAllergies?, chronicConditions? }
// Patient (own/dependent), the treating doctor, or nurse (triage).
export const PATCH = guarded(['PATIENT', 'DOCTOR', 'NURSE'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const body = await readBody(request);
  const a = await authorizeClinicalRead(session, id, request);
  if (!a.ok) return fail(a.error, a.status);
  if (a.via === 'BREAK_GLASS' || a.via === 'CONSENT') return fail('Only the treating doctor can edit medical info.', 403);

  const data = {};
  for (const k of ['knownAllergies', 'chronicConditions']) {
    if (body[k] !== undefined) {
      const v = clean(body[k]);
      if (!v) return fail(`${k} must be a list of up to 50 short strings.`);
      data[k] = v;
    }
  }
  if (!Object.keys(data).length) return fail('Nothing to update.');

  const s = (session.user.role || '').toUpperCase() === 'PATIENT' ? actingSession(session, a.patientId) : session;
  const p = await withRLSContext(s, (tx) =>
    tx.patient.update({ where: { id: a.patientId }, data, select: { id: true, knownAllergies: true, chronicConditions: true } }));
  await logAudit(session.user.id, session.user.name || 'User', (session.user.role || '').toUpperCase(),
    'MEDICAL_INFO_UPDATED', a.patientId, { fields: Object.keys(data) }).catch(console.error);
  return ok(p);
});
