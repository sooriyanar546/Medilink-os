import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError } from '@/lib/http';
import { doctorOwnsVisit } from '@/lib/access';
import { normalizeMedications, checkAllergies } from '@/lib/rx';
import { resolveFollowUp } from '@/lib/followup';

const trimOrNull = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) || null : undefined);

async function loadOwnedVisit(tx, session, id) {
  const v = await tx.visit.findUnique({
    where: { id },
    include: { patient: { select: { id: true, name: true, knownAllergies: true } }, clinicalNote: true },
  });
  if (!v) throw new HttpError(404, 'Visit not found');
  if (!doctorOwnsVisit(session, v)) throw new HttpError(403, 'This visit belongs to another doctor.');
  return v;
}

// GET /api/visits/[id]/prescription — current draft/signed note + allergy warnings
export const GET = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const v = await withRLSContext(session, (tx) => loadOwnedVisit(tx, session, id));
  const meds = Array.isArray(v.clinicalNote?.medications) ? v.clinicalNote.medications : [];
  return ok({
    note: v.clinicalNote,
    allergies: v.patient.knownAllergies,
    allergyWarnings: checkAllergies(meds, v.patient.knownAllergies),
  });
});

// PUT /api/visits/[id]/prescription — save the draft (medicines, advice, follow-up, referral).
// A SIGNED note is immutable: changes after signing would silently alter what the patient and pharmacy hold.
export const PUT = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const body = await readBody(request);

  const result = await withRLSContext(session, async (tx) => {
    const v = await loadOwnedVisit(tx, session, id);
    if (v.status === 'COMPLETED' || v.clinicalNote?.status === 'SIGNED') {
      throw new HttpError(409, 'This prescription is already signed and can no longer be edited.');
    }

    const data = {};
    let meds;
    if (body.medications !== undefined) {
      const n = normalizeMedications(body.medications);
      if (!n.ok) throw new HttpError(400, n.errors[0], { errors: n.errors });
      meds = n.meds;
      data.medications = meds;
    }
    for (const k of ['subjective', 'objective', 'assessment', 'plan']) {
      const val = trimOrNull(body[k], 4000);
      if (val !== undefined) data[k] = val;
    }
    const fu = resolveFollowUp(body);
    if (fu !== undefined) data.followUpDate = fu;
    if (body.referralDepartment !== undefined) data.referralDepartment = trimOrNull(body.referralDepartment, 80);

    const note = await tx.clinicalNote.upsert({
      where: { visitId: id },
      create: { visitId: id, rawTranscript: '', status: 'DRAFT', ...data },
      update: data,
    });
    const effective = Array.isArray(note.medications) ? note.medications : [];
    return { note, warnings: checkAllergies(effective, v.patient.knownAllergies), patientId: v.patientId };
  });

  await logAudit(session.user.id, session.user.name || 'Doctor', 'DOCTOR', 'PRESCRIPTION_DRAFT_SAVED', result.patientId,
    { visitId: id, medicineCount: Array.isArray(result.note.medications) ? result.note.medications.length : 0 });
  return ok({ success: true, note: result.note, allergyWarnings: result.warnings });
});
