import { withRLSContext } from '@/lib/rlsContext';
import { notify } from '@/lib/pusher';
import { channels } from '@/lib/channels';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError } from '@/lib/http';

const METHODS = ['CASH', 'UPI', 'CARD', 'INSURANCE'];

// POST /api/billing-claims/pay — { claimId, paymentMethod }
// Only the cashier/admin who actually received the money may mark an invoice paid.
// (Patients cannot self-mark; online payment is a later phase.)
export const POST = guarded(['CASHIER', 'ADMIN'], async (request, session) => {
  const { claimId, paymentMethod } = await readBody(request);
  if (!claimId || !METHODS.includes(paymentMethod)) return fail(`claimId and paymentMethod (${METHODS.join('/')}) are required.`);

  const claim = await withRLSContext(session, async (tx) => {
    const c = await tx.billingClaim.findUnique({ where: { id: claimId }, include: { visit: { select: { patientId: true } } } });
    if (c && !c.visit) throw new HttpError(500, 'Invoice has no visit access');
    if (!c) return null;
    if (c.paymentStatus === 'PAID') return 'PAID';
    const r = await tx.billingClaim.updateMany({
      where: { id: claimId, paymentStatus: { not: 'PAID' } },
      data: { paymentStatus: 'PAID', status: 'APPROVED', paymentMethod, paidAt: new Date(), resolvedAt: new Date() },
    });
    return r.count ? c : 'PAID';
  });
  if (!claim) return fail('Invoice not found.', 404);
  if (claim === 'PAID') return fail('Already paid.', 409);

  await logAudit(session.user.id, session.user.name || 'Cashier', (session.user.role || '').toUpperCase(),
    'PAYMENT_RECORDED', claim.visit.patientId, { claimId, paymentMethod, amount: claim.amount }).catch(console.error);
  await notify(channels.patient(claim.visit.patientId), 'payment-received', { claimId });
  return ok({ success: true });
});
