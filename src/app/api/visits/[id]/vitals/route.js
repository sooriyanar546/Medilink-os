import { withRLSContext } from '@/lib/rlsContext';
import { notify } from '@/lib/pusher';
import { channels } from '@/lib/channels';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';

const num = (v, min, max) => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : NaN;
};

// PATCH /api/visits/[id]/vitals — triage vitals (nurse, or the treating doctor)
// body: { bpSystolic, bpDiastolic, heartRate, temperature(°C), spo2, weight, glucose }
export const PATCH = guarded(['NURSE', 'DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const b = await readBody(request);
  const f = {
    bpSystolic: num(b.bpSystolic, 40, 300), bpDiastolic: num(b.bpDiastolic, 20, 200),
    heartRate: num(b.heartRate, 20, 300), temperature: num(b.temperature, 30, 45),
    spo2: num(b.spo2, 30, 100), weight: num(b.weight, 0.3, 500), glucose: num(b.glucose, 10, 1500),
  };
  const bad = Object.entries(f).filter(([, v]) => Number.isNaN(v)).map(([k]) => k);
  if (bad.length) return fail(`Out-of-range or invalid: ${bad.join(', ')}`);
  const vitals = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
  if (!Object.keys(vitals).length) return fail('No vitals provided.');
  if (f.bpSystolic && f.bpDiastolic && f.bpDiastolic >= f.bpSystolic) return fail('Diastolic must be lower than systolic.');
  vitals.bp = f.bpSystolic && f.bpDiastolic ? `${f.bpSystolic}/${f.bpDiastolic}` : undefined;
  vitals.recordedAt = new Date().toISOString();

  const visit = await withRLSContext(session, async (tx) => {
    const v = await tx.visit.findUnique({ where: { id }, select: { id: true, patientId: true, doctorId: true, status: true } });
    if (!v) return null;
    if ((session.user.role || '').toUpperCase() === 'DOCTOR' && v.doctorId !== session.user.doctorId) return 'FORBIDDEN';
    if (v.status === 'COMPLETED') return 'DONE';
    await tx.visit.update({ where: { id }, data: { vitals } });
    return v;
  });
  if (!visit) return fail('Visit not found', 404);
  if (visit === 'FORBIDDEN') return fail('This visit belongs to another doctor.', 403);
  if (visit === 'DONE') return fail('Visit is already completed.', 409);

  await logAudit(session.user.id, session.user.name || 'Staff', (session.user.role || '').toUpperCase(),
    'CAPTURED_VITALS', visit.patientId, { visitId: id }).catch(console.error);
  await notify(channels.queue(), 'vitals-updated', { visitId: id });
  return ok({ success: true });
});
