import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { resolveActingPatientId, actingSession } from '@/lib/access';

// POST /api/billing-claims — front desk (ADMIN/CASHIER) creates or updates the claim for a visit.
// Clinical notes are NOT sent to any AI service from here: billing staff have no clinical access.
export const POST = guarded(['ADMIN', 'CASHIER'], async (request, session) => {
  const { visitId, amount, tpaName } = await readBody(request);
  const amt = Number(amount);
  if (!visitId || !Number.isFinite(amt) || amt < 0 || amt > 10_000_000) return fail('visitId and a valid amount are required.');

  const claim = await withRLSContext(session, async (tx) => {
    const visit = await tx.visit.findUnique({ where: { id: visitId }, select: { id: true } });
    if (!visit) return null;
    const existing = await tx.billingClaim.findUnique({ where: { visitId }, select: { paymentStatus: true } });
    if (existing?.paymentStatus === 'PAID') return 'PAID';
    return tx.billingClaim.upsert({
      where: { visitId },
      update: { amount: amt, tpaName: tpaName || null },
      create: { visitId, amount: amt, tpaName: tpaName || null, status: 'PENDING' },
    });
  });
  if (!claim) return fail('Visit not found.', 404);
  if (claim === 'PAID') return fail('This invoice is already paid and cannot be changed.', 409);
  await logAudit(session.user.id, session.user.name || 'Staff', (session.user.role || '').toUpperCase(),
    'BILLING_CLAIM_SAVED', null, { visitId, amount: amt }).catch(console.error);
  return ok({ success: true, billingClaim: claim });
});

// GET /api/billing-claims — staff: all; patient: own (or ?patientId= dependent)
export const GET = guarded(['PATIENT', 'ADMIN', 'CASHIER'], async (request, session) => {
  const role = (session.user.role || '').toUpperCase();
  let s = session; const where = {};
  if (role === 'PATIENT') {
    const r = await resolveActingPatientId(session, new URL(request.url).searchParams.get('patientId'));
    if (r.error) return fail(r.error, r.status);
    s = actingSession(session, r.patientId);
    where.visit = { patientId: r.patientId };
  }
  const claims = await withRLSContext(s, (tx) =>
    tx.billingClaim.findMany({
      where,
      include: { visit: { select: { id: true, checkInAt: true, patient: { select: { id: true, name: true } }, doctor: { select: { id: true, name: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }));
  return ok(claims);
});
