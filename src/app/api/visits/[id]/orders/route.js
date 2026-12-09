import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError } from '@/lib/http';
import { doctorOwnsVisit } from '@/lib/access';
import { CATEGORIES } from '@/lib/labs';
import catalog from '@/data/tests.json';

const BY_ID = new Map(catalog.tests.map((t) => [t.id, t]));

async function ownedVisit(tx, session, id) {
  const v = await tx.visit.findUnique({ where: { id }, select: { id: true, doctorId: true, patientId: true, status: true } });
  if (!v) throw new HttpError(404, 'Visit not found');
  if (!doctorOwnsVisit(session, v)) throw new HttpError(403, 'This visit belongs to another doctor.');
  return v;
}

// GET /api/visits/[id]/orders — tests ordered in this consultation, with status
export const GET = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const orders = await withRLSContext(session, async (tx) => {
    await ownedVisit(tx, session, id);
    return tx.labReport.findMany({ where: { visitId: id }, orderBy: { createdAt: 'asc' } });
  });
  return ok(orders);
});

// POST /api/visits/[id]/orders — order lab / radiology tests from the consultation screen.
// body: { tests: [{ id }] | [{ name, category }] }   (id = catalog id; name = free-text "other" test)
export const POST = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const { tests } = await readBody(request);
  if (!Array.isArray(tests) || tests.length === 0 || tests.length > 20) return fail('Choose 1–20 tests to order.', 400);

  const wanted = tests.map((t) => {
    if (t?.id) {
      const c = BY_ID.get(t.id);
      if (!c) throw new HttpError(400, `Unknown test "${t.id}"`);
      return { name: c.name, category: c.category, price: c.price || 0 };
    }
    const name = String(t?.name ?? '').trim().slice(0, 100);
    if (name.length < 2) throw new HttpError(400, 'Each test needs a name.');
    const category = CATEGORIES.includes(t?.category) ? t.category : 'LAB';
    return { name, category, price: 0 };
  });

  const { created, skipped, patientId } = await withRLSContext(session, async (tx) => {
    const v = await ownedVisit(tx, session, id);
    if (v.status === 'COMPLETED') throw new HttpError(409, 'The consultation is already completed.');
    const existing = await tx.labReport.findMany({ where: { visitId: id }, select: { testName: true } });
    const have = new Set(existing.map((e) => e.testName.toLowerCase()));
    const fresh = wanted.filter((w) => !have.has(w.name.toLowerCase()));
    const skippedNames = wanted.filter((w) => have.has(w.name.toLowerCase())).map((w) => w.name);
    if (fresh.length) {
      await tx.labReport.createMany({
        data: fresh.map((w) => ({
          patientId: v.patientId, visitId: id, testName: w.name, category: w.category, price: w.price,
          rawData: { type: 'ORDER' }, isOrdered: true, orderedBy: v.doctorId, orderedAt: new Date(),
        })),
      });
    }
    return { created: fresh.length, skipped: skippedNames, patientId: v.patientId };
  });

  await logAudit(session.user.id, session.user.name || 'Doctor', 'DOCTOR', 'DIAGNOSTICS_ORDERED', patientId,
    { visitId: id, tests: wanted.map((w) => w.name) });
  return ok({ success: true, created, alreadyOrdered: skipped }, 201);
});

// DELETE /api/visits/[id]/orders?labReportId= — cancel an order that has no result yet
export const DELETE = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const labReportId = new URL(request.url).searchParams.get('labReportId');
  if (!labReportId) return fail('labReportId is required', 400);

  const patientId = await withRLSContext(session, async (tx) => {
    const v = await ownedVisit(tx, session, id);
    const r = await tx.labReport.findUnique({ where: { id: labReportId } });
    if (!r || r.visitId !== id) throw new HttpError(404, 'Order not found');
    if (!r.isOrdered || r.resultedAt) throw new HttpError(409, 'A result has already been entered; it cannot be cancelled.');
    await tx.labReport.delete({ where: { id: labReportId } });
    return v.patientId;
  });
  await logAudit(session.user.id, session.user.name || 'Doctor', 'DOCTOR', 'DIAGNOSTIC_ORDER_CANCELLED', patientId, { visitId: id, labReportId });
  return ok();
});
