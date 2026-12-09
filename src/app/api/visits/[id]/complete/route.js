import { withRLSContext } from '@/lib/rlsContext';
import prisma from '@/lib/prisma';
import { logAudit } from '@/lib/audit';
import { guarded, ok, readBody, HttpError } from '@/lib/http';
import { doctorOwnsVisit } from '@/lib/access';
import { checkAllergies } from '@/lib/rx';
import { waitedMinutes } from '@/lib/queue';
import { resolveFollowUp } from '@/lib/followup';
import { notify } from '@/lib/pusher';
import { channels, events } from '@/lib/channels';
import { clinicDateString, clinicDayBounds } from '@/lib/time';

const DEFAULT_FEE = Number(process.env.CLINIC_DEFAULT_CONSULT_FEE || 0);

// PATCH /api/visits/[id]/complete — sign the prescription and finish the consultation.
// body: { callNext?: boolean (default true, legacy UI), acknowledgeAllergyWarnings?: boolean,
//         followUpDays?|followUpDate?, referralDepartment? }
export const PATCH = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const body = await readBody(request);
  const callNext = body.callNext !== false;
  const followUp = resolveFollowUp(body);
  const referral = typeof body.referralDepartment === 'string' ? body.referralDepartment.trim().slice(0, 80) || null : undefined;

  const out = await withRLSContext(session, async (tx) => {
    const visit = await tx.visit.findUnique({
      where: { id },
      include: {
        doctor: { select: { id: true, name: true, consultationFee: true } },
        patient: { select: { id: true, knownAllergies: true, insuranceProvider: true } },
        clinicalNote: true,
      },
    });
    if (!visit) throw new HttpError(404, 'Visit not found');
    if (!doctorOwnsVisit(session, visit)) throw new HttpError(403, 'This visit belongs to another doctor.');
    if (visit.status === 'COMPLETED') throw new HttpError(409, 'Visit already completed');
    if (!['WAITING', 'CONSULTING'].includes(visit.status)) throw new HttpError(409, `A ${visit.status.toLowerCase()} visit cannot be completed.`);

    // Safety net: a known allergy must be acknowledged before the prescription is signed.
    const meds = Array.isArray(visit.clinicalNote?.medications) ? visit.clinicalNote.medications : [];
    const warnings = checkAllergies(meds, visit.patient.knownAllergies);
    if (warnings.length && body.acknowledgeAllergyWarnings !== true) {
      throw new HttpError(409, 'Allergy warning: review the highlighted medicines, then confirm to sign.', { allergyWarnings: warnings });
    }

    const now = new Date();

    // 1. Close the visit (guarded update: a double-click cannot complete it twice)
    const closed = await tx.visit.updateMany({
      where: { id, status: { in: ['WAITING', 'CONSULTING'] } },
      data: {
        status: 'COMPLETED', completedAt: now,
        ...(visit.consultedAt ? {} : { consultedAt: now, waitTime: waitedMinutes(visit.checkInAt, now) }),
      },
    });
    if (closed.count !== 1) throw new HttpError(409, 'Visit already completed');

    // 2. Sign the note (create an empty one if only follow-up/referral were set)
    let note = visit.clinicalNote;
    const signData = { status: 'SIGNED', requiresPhysicianSignature: false, pharmacyStatus: 'PENDING',
      ...(followUp !== undefined && { followUpDate: followUp }), ...(referral !== undefined && { referralDepartment: referral }) };
    if (note) note = await tx.clinicalNote.update({ where: { visitId: id }, data: signData });
    else if (followUp !== undefined || referral !== undefined) note = await tx.clinicalNote.create({ data: { visitId: id, rawTranscript: '', ...signData } });

    // 3. Itemised invoice: consultation fee + diagnostics ordered in this visit
    const tests = await tx.labReport.findMany({ where: { visitId: id }, select: { testName: true, category: true, price: true } });
    const items = [];
    const fee = visit.doctor.consultationFee > 0 ? visit.doctor.consultationFee : DEFAULT_FEE;
    items.push({ type: 'CONSULTATION', description: `Consultation — ${visit.doctor.name}`, amount: fee });
    for (const t of tests) items.push({ type: t.category, description: t.testName, amount: t.price || 0 });
    const amount = items.reduce((s, i) => s + i.amount, 0);

    const existing = await tx.billingClaim.findUnique({ where: { visitId: id } });
    const invoice = existing
      ? (existing.paymentStatus === 'PAID' ? existing
         : await tx.billingClaim.update({ where: { visitId: id }, data: { amount, lineItems: items } }))
      : await tx.billingClaim.create({ data: { visitId: id, amount, lineItems: items, tpaName: visit.patient.insuranceProvider || null } });

    // 4. Tell the patient their prescription is ready (in-app message)
    if (meds.length) {
      await tx.message.createMany({ data: [{ patientId: visit.patientId, channel: 'APP', deliveryStatus: 'DELIVERED',
        content: `Your prescription from ${visit.doctor.name} is ready. Open Prescriptions to view or download it.` }] });
    }

    // 5. Optionally call the next waiting patient (legacy "Sign & Next Patient")
    let next = null;
    if (callNext) {
      const stillBusy = await tx.visit.findFirst({ where: { doctorId: visit.doctorId, status: 'CONSULTING' }, select: { id: true } });
      if (!stillBusy) {
        const cand = await tx.visit.findFirst({ where: { doctorId: visit.doctorId, status: 'WAITING' }, orderBy: { queuePosition: 'asc' } });
        if (cand) next = await tx.visit.update({ where: { id: cand.id }, data: { status: 'CONSULTING', consultedAt: now, waitTime: waitedMinutes(cand.checkInAt, now) } });
      }
    }
    return { visit, note, invoice, next, hadMeds: meds.length > 0 };
  });

  // Non-RLS bookkeeping (best-effort — must not undo a signed prescription)
  try {
    await prisma.appointment.updateMany({ where: { visitId: id, status: 'CHECKED_IN' }, data: { status: 'COMPLETED' } });
    const [start, end] = clinicDayBounds(clinicDateString());
    const metric = await prisma.hospitalMetric.findFirst({ where: { date: { gte: start, lt: end } } });
    if (metric) await prisma.hospitalMetric.update({ where: { id: metric.id }, data: { consultationCount: { increment: 1 } } });
    else await prisma.hospitalMetric.create({ data: { date: start, consultationCount: 1 } });
    await prisma.doctor.update({ where: { id: out.visit.doctorId }, data: { consultationsToday: { increment: 1 } } });
  } catch (e) { console.error('[complete] bookkeeping failed:', e?.message); }

  await logAudit(session.user.id, session.user.name || 'Doctor', 'DOCTOR', 'COMPLETED_CONSULTATION', out.visit.patientId,
    { visitId: id, signed: !!out.note, medicines: out.hadMeds, invoiceAmount: out.invoice.amount,
      allergyOverride: body.acknowledgeAllergyWarnings === true || undefined });
  await notify(channels.queue(), events.QUEUE_UPDATED, { doctorId: out.visit.doctorId, completedVisitId: id, nextVisitId: out.next?.id || null });
  await notify(channels.patient(out.visit.patientId), 'prescription-ready', { visitId: id });
  if (out.next) await notify(channels.patient(out.next.patientId), 'patient-called', { visitId: out.next.id, tokenNumber: out.next.tokenNumber });

  return ok({
    success: true,
    completedVisitId: id,
    nextPatientId: out.next?.id || null,
    invoice: out.invoice,
    message: out.next ? 'Next patient is now in consultation.' : 'Queue is now empty.',
  });
});
