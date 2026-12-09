import { withRLSContext } from '@/lib/rlsContext';
import { guarded, ok, fail } from '@/lib/http';
import { resolveActingPatientId, actingSession } from '@/lib/access';
import { describeSlots, describeMedication, TIMING_LABEL } from '@/lib/rx';

// GET /api/patient/prescriptions?patientId=  — signed prescriptions with Morning/Afternoon/Night timing.
export const GET = guarded(['PATIENT'], async (request, session) => {
  const r = await resolveActingPatientId(session, new URL(request.url).searchParams.get('patientId'));
  if (r.error) return fail(r.error, r.status);

  const notes = await withRLSContext(actingSession(session, r.patientId), (tx) => tx.clinicalNote.findMany({
    where: { status: 'SIGNED', visit: { patientId: r.patientId } },
    orderBy: { createdAt: 'desc' }, take: 50,
    include: { visit: { select: { id: true, checkInAt: true, tokenNumber: true, doctor: { select: { name: true, specialization: true } } } } },
  }));

  return ok(notes.map((n) => {
    const meds = Array.isArray(n.medications) ? n.medications : [];
    return {
      visitId: n.visitId,
      date: n.visit.checkInAt,
      doctor: n.visit.doctor,
      diagnosis: n.assessment,
      advice: n.plan,
      followUpDate: n.followUpDate,
      referralDepartment: n.referralDepartment,
      pharmacyStatus: n.pharmacyStatus,
      medications: meds.map((m) => ({
        drugName: m.drugName, strength: m.strength || m.dosage || '', form: m.form || '',
        frequency: m.frequency, slots: describeSlots(m.frequency),
        timing: m.timing || null, timingLabel: TIMING_LABEL[m.timing] || '',
        durationDays: m.durationDays ?? null, notes: m.notes || '', summary: describeMedication(m),
      })),
    };
  }));
});
