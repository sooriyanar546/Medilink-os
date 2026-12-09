import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, fail, HttpError } from '@/lib/http';
import { resolveActingPatientId, actingSession, doctorOwnsVisit } from '@/lib/access';
import { buildPrescriptionPdf } from '@/lib/rxPdf';

export const runtime = 'nodejs';

// GET /api/prescriptions/[visitId]/pdf?patientId=
// Downloadable prescription. Only SIGNED prescriptions can be downloaded.
//   PATIENT: their own visits, or a dependent's (pass ?patientId=<profile>)
//   DOCTOR : own visits
export const GET = guarded(['PATIENT', 'DOCTOR'], async (request, session, ctx) => {
  const { visitId } = await ctx.params;
  const role = (session.user.role || '').toUpperCase();
  let rlsSession = session;
  let wantPatient = null;

  if (role === 'PATIENT') {
    const r = await resolveActingPatientId(session, new URL(request.url).searchParams.get('patientId'));
    if (r.error) return fail(r.error, r.status);
    wantPatient = r.patientId;
    rlsSession = actingSession(session, r.patientId);
  }

  const visit = await withRLSContext(rlsSession, (tx) => tx.visit.findFirst({
    where: { id: visitId, ...(wantPatient && { patientId: wantPatient }) },
    include: {
      patient: { select: { name: true, dob: true, gender: true, phone: true, bloodGroup: true, knownAllergies: true } },
      doctor: { select: { id: true, name: true, specialization: true, department: true } },
      clinicalNote: true,
      labReports: { select: { testName: true } },
    },
  }));
  if (!visit) throw new HttpError(404, 'Prescription not found.');
  if (role === 'DOCTOR' && !doctorOwnsVisit(session, visit)) throw new HttpError(403, 'Forbidden');
  const note = visit.clinicalNote;
  if (!note || note.status !== 'SIGNED') throw new HttpError(403, 'This prescription has not been signed by the doctor yet.');

  const pdf = await buildPrescriptionPdf({
    clinic: { name: process.env.CLINIC_NAME || 'Clinic', address: process.env.CLINIC_ADDRESS || '', phone: process.env.CLINIC_PHONE || '', regNo: process.env.CLINIC_REG_NO || '' },
    doctor: visit.doctor,
    patient: { ...visit.patient, allergies: visit.patient.knownAllergies },
    visit: { date: visit.checkInAt, token: visit.tokenNumber, vitals: visit.vitals },
    note, medications: Array.isArray(note.medications) ? note.medications : [],
    tests: visit.labReports.map((l) => l.testName), signedAt: visit.completedAt || note.createdAt,
  });

  await logAudit(session.user.id, session.user.name || 'User', role, 'PRESCRIPTION_PDF_DOWNLOADED', visit.patientId, { visitId });
  return new Response(pdf, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="prescription-${visit.tokenDay || 'visit'}-T${visit.tokenNumber ?? ''}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
});
