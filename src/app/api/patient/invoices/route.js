import { withRLSContext } from '@/lib/rlsContext';
import { guarded, ok, fail } from '@/lib/http';
import { resolveActingPatientId, actingSession } from '@/lib/access';

// GET /api/patient/invoices?patientId=  — itemised bills with payment + insurance/TPA status.
// Payment is recorded at the clinic counter in this pilot (no online gateway yet).
export const GET = guarded(['PATIENT'], async (request, session) => {
  const r = await resolveActingPatientId(session, new URL(request.url).searchParams.get('patientId'));
  if (r.error) return fail(r.error, r.status);

  const claims = await withRLSContext(actingSession(session, r.patientId), (tx) => tx.billingClaim.findMany({
    where: { visit: { patientId: r.patientId } },
    orderBy: { createdAt: 'desc' }, take: 50,
    include: { visit: { select: { checkInAt: true, tokenNumber: true, doctor: { select: { name: true } } } } },
  }));

  return ok(claims.map((c) => ({
    id: c.id,
    visitId: c.visitId,
    date: c.visit.checkInAt,
    doctor: c.visit.doctor.name,
    amount: c.amount,
    lineItems: Array.isArray(c.lineItems) ? c.lineItems : [],
    paymentStatus: c.paymentStatus,        // UNPAID | PAID
    paidAt: c.paidAt,
    paymentMethod: c.paymentMethod,
    insurance: c.tpaName ? { provider: c.tpaName, claimStatus: c.status } : null,
  })));
});
