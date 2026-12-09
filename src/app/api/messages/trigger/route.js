import { withRLSContext } from '@/lib/rlsContext';
import { notify } from '@/lib/pusher';
import { channels } from '@/lib/channels';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { resolveActingPatientId, actingSession, doctorHasCareRelationship } from '@/lib/access';

// POST /api/messages/trigger — in-app message to a patient.
// Staff/doctor: only to patients they care for. Patient: only to themselves (legacy demo buttons).
// Channel is always APP: nothing is sent over WhatsApp/SMS in this phase.
export const POST = guarded(['DOCTOR', 'NURSE', 'PATIENT'], async (request, session) => {
  const { patientId, content } = await readBody(request);
  if (!patientId || typeof content !== 'string' || !content.trim() || content.length > 1000) {
    return fail('patientId and content (max 1000 chars) are required');
  }
  const role = (session.user.role || '').toUpperCase();
  let s = session;
  if (role === 'PATIENT') {
    const r = await resolveActingPatientId(session, patientId);
    if (r.error || r.patientId !== session.user.patientId) return fail('Forbidden', 403);
    s = actingSession(session, patientId);
  } else if (role === 'DOCTOR' && !(await doctorHasCareRelationship(session, patientId))) {
    return fail('Forbidden: you have no care relationship with this patient.', 403);
  }
  await withRLSContext(s, (tx) =>
    tx.message.createMany({ data: [{ patientId, content: content.trim(), channel: 'APP', deliveryStatus: 'DELIVERED' }] }));
  await notify(channels.patient(patientId), 'message-received', {});
  return ok({ success: true });
});
