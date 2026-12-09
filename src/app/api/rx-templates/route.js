import { withRLSContext } from '@/lib/rlsContext';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { normalizeMedications } from '@/lib/rx';

const s = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

// Saved dosage templates, private to each doctor (e.g. "Viral fever": Paracetamol 650 mg 1-0-1 after food x 5 days)
export const GET = guarded(['DOCTOR'], async (request, session) => {
  const rows = await withRLSContext(session, (tx) =>
    tx.rxTemplate.findMany({ where: { doctorId: session.user.doctorId }, orderBy: { name: 'asc' }, take: 200 }));
  return ok(rows);
});

export const POST = guarded(['DOCTOR'], async (request, session) => {
  const b = await readBody(request);
  const name = s(b.name, 80);
  if (!name) return fail('Template name is required.');
  const n = normalizeMedications([{ drugName: b.drugName, strength: b.strength, form: b.form, frequency: b.frequency, timing: b.timing, durationDays: b.durationDays, notes: b.notes }]);
  if (!n.ok) return fail(n.errors[0]);
  const m = n.meds[0];
  await withRLSContext(session, (tx) => tx.rxTemplate.createMany({ data: [{
    doctorId: session.user.doctorId, name, drugName: m.drugName, strength: m.strength || null, form: m.form || null,
    frequency: m.frequency, timing: m.timing, durationDays: m.durationDays ?? null, notes: m.notes || null,
  }] }));
  return ok({ success: true }, 201);
});

export const DELETE = guarded(['DOCTOR'], async (request, session) => {
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return fail('id is required');
  const r = await withRLSContext(session, (tx) => tx.rxTemplate.deleteMany({ where: { id, doctorId: session.user.doctorId } }));
  return r.count ? ok() : fail('Template not found', 404);
});
