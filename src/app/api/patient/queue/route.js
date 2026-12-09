import { withRLSContext } from '@/lib/rlsContext';
import { guarded, ok, fail } from '@/lib/http';
import { resolveActingPatientId, actingSession } from '@/lib/access';
import { queueStandingFor } from '@/lib/queue';
import { clinicDateString } from '@/lib/time';

// GET /api/patient/queue?patientId=  — live token tracker for the signed-in patient (or a dependent).
export const GET = guarded(['PATIENT'], async (request, session) => {
  const r = await resolveActingPatientId(session, new URL(request.url).searchParams.get('patientId'));
  if (r.error) return fail(r.error, r.status);

  const visit = await withRLSContext(actingSession(session, r.patientId), (tx) => tx.visit.findFirst({
    where: { patientId: r.patientId, status: { in: ['WAITING', 'CONSULTING'] }, tokenDay: clinicDateString() },
    orderBy: { checkInAt: 'desc' },
    include: { doctor: { select: { id: true, name: true, specialization: true, isOnBreak: true } } },
  }));
  if (!visit) return ok({ active: false });

  const standing = await queueStandingFor(visit);
  return ok({
    active: true,
    visitId: visit.id,
    status: visit.status,           // WAITING | CONSULTING
    tokenNumber: visit.tokenNumber,
    visitType: visit.visitType,
    checkInAt: visit.checkInAt,
    doctor: { name: visit.doctor.name, specialization: visit.doctor.specialization, onBreak: visit.doctor.isOnBreak },
    ...standing,
  });
});
