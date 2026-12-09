import { withRLSContext } from '@/lib/rlsContext';
import { guarded, ok, fail } from '@/lib/http';
import { resolveActingPatientId, actingSession, authorizeClinicalRead } from '@/lib/access';

// GET /api/messages?patientId=... — patient (own/dependent) or a doctor with a care relationship / NURSE
export const GET = guarded(['PATIENT', 'DOCTOR', 'NURSE'], async (request, session) => {
  const requested = new URL(request.url).searchParams.get('patientId');
  const role = (session.user.role || '').toUpperCase();
  let s = session; let patientId = requested;
  if (role === 'PATIENT') {
    const r = await resolveActingPatientId(session, requested);
    if (r.error) return fail(r.error, r.status);
    patientId = r.patientId; s = actingSession(session, patientId);
  } else {
    if (!patientId) return fail('patientId is required');
    const a = await authorizeClinicalRead(session, patientId, request);
    if (!a.ok) return fail(a.error, a.status);
  }
  const messages = await withRLSContext(s, (tx) =>
    tx.message.findMany({ where: { patientId }, orderBy: { sentAt: 'desc' }, take: 100 }));
  return ok(messages);
});
