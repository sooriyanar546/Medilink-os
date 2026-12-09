import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail } from '@/lib/http';
import { authorizeClinicalRead } from '@/lib/access';

// GET /api/patients/[id]/snapshot — one-screen patient summary for the consult screen.
export const GET = guarded(['DOCTOR', 'NURSE'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const a = await authorizeClinicalRead(session, id, request);
  if (!a.ok) return fail(a.error, a.status, { breakGlassAvailable: a.breakGlassAvailable });

  const data = await withRLSContext(session, async (tx) => {
    const patient = await tx.patient.findUnique({
      where: { id },
      select: {
        id: true, name: true, dob: true, gender: true, phone: true, bloodGroup: true,
        knownAllergies: true, chronicConditions: true,
      },
    });
    if (!patient) return null;

    const latestTriage = await tx.visit.findFirst({
      where: { patientId: id, vitals: { not: null } },
      orderBy: { checkInAt: 'desc' },
      select: { id: true, vitals: true, checkInAt: true },
    });
    // Doctors only see notes (diagnosis, prescriptions) from SIGNED visits; nurses do not see notes at all.
    const role = (session.user.role || '').toUpperCase();
    const past = role === 'DOCTOR'
      ? await tx.visit.findMany({
          where: { patientId: id, status: 'COMPLETED', clinicalNote: { status: 'SIGNED' } },
          orderBy: { checkInAt: 'desc' },
          take: 10,
          select: {
            id: true, checkInAt: true, reason: true, visitType: true,
            doctor: { select: { name: true } },
            clinicalNote: { select: { assessment: true, medications: true, followUpDate: true } },
          },
        })
      : [];
    const labs = await tx.labReport.findMany({
      where: { patientId: id, isOrdered: false },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, testName: true, category: true, severity: true, createdAt: true, verifiedAt: true },
    });
    const vitalTrend = await tx.vitalLog.findMany({
      where: { patientId: id },
      orderBy: { measuredAt: 'desc' },
      take: 10,
    });
    return { patient, latestTriage, past, labs, vitalTrend };
  });
  if (!data) return fail('Patient not found', 404);

  await logAudit(session.user.id, session.user.name || 'Staff', (session.user.role || '').toUpperCase(),
    'PATIENT_SNAPSHOT_VIEWED', id, { via: a.via }).catch(console.error);
  return ok(data);
});
