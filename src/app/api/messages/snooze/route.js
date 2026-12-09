import { withRLSContext } from '@/lib/rlsContext';
import { notify } from '@/lib/pusher';
import { channels } from '@/lib/channels';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { resolveActingPatientId, actingSession } from '@/lib/access';

// POST /api/messages/snooze — a patient snoozes a medicine reminder (in-app only).
export const POST = guarded(['PATIENT'], async (request, session) => {
  const b = await readBody(request);
  const r = await resolveActingPatientId(session, b.patientId);
  if (r.error) return fail(r.error, r.status);
  const delaySeconds = Math.min(Math.max(Number(b.delaySeconds) || 30, 10), 3600);
  const medicationName = String(b.medicationName || 'Medicine').slice(0, 100);
  const scheduledAt = new Date(Date.now() + delaySeconds * 1000);
  await withRLSContext(actingSession(session, r.patientId), (tx) =>
    tx.snoozedReminder.createMany({ data: [{ patientId: r.patientId, medicationName, scheduledAt, status: 'PENDING', channel: 'APP' }] }));
  await logAudit(session.user.id, session.user.name || 'Patient', 'PATIENT', 'REMINDER_SNOOZED', r.patientId, { delaySeconds }).catch(console.error);
  await notify(channels.patient(r.patientId), 'compliance-snoozed', { scheduledAt });
  return ok({ success: true, scheduledAt });
});
