/**
 * lib/access.js — who may see / act on which patient.
 *
 *  PATIENT : their own record, plus dependent profiles they created (FamilyLink).
 *  DOCTOR  : patients they have a visit with (care relationship), or an active
 *            signed consent, or a documented emergency "break glass".
 *  NURSE   : front-desk / triage access.
 *  ADMIN, CASHIER, PHARMACIST : never clinical data through this path.
 */
import prisma from '@/lib/prisma';
import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { verifyPatientAccess } from '@/lib/consentGuard';
import { channels, events } from '@/lib/channels';
import { notify } from '@/lib/pusher';

export const BREAK_GLASS_HEADER = 'x-break-glass-reason';
const MIN_REASON_LEN = 10;

/**
 * For a PATIENT session: which patient record is this request acting on?
 * Returns { patientId } or { error, status }.
 */
export async function resolveActingPatientId(session, requestedPatientId) {
  const own = session?.user?.patientId;
  if (!own) return { error: 'No patient profile linked to this account.', status: 400 };
  if (!requestedPatientId || requestedPatientId === own) return { patientId: own };

  const link = await prisma.familyLink.findUnique({
    where: {
      guardianPatientId_dependentPatientId: {
        guardianPatientId: own,
        dependentPatientId: requestedPatientId,
      },
    },
    select: { id: true },
  });
  if (!link) return { error: 'Forbidden: that profile is not linked to your account.', status: 403 };
  return { patientId: requestedPatientId };
}

/** Session clone whose RLS patient context is the profile being acted on. */
export function actingSession(session, patientId) {
  return { ...session, user: { ...session.user, patientId } };
}

/** Does this doctor have (or had) a visit with the patient? */
export async function doctorHasCareRelationship(session, patientId) {
  const doctorId = session?.user?.doctorId;
  if (!doctorId) return false;
  const v = await withRLSContext(session, (tx) =>
    tx.visit.findFirst({ where: { patientId, doctorId }, select: { id: true } })
  );
  return !!v;
}

/**
 * Decide whether `session` may READ clinical data of `patientId`.
 * Returns { ok: true, via, patientId } | { ok: false, status, error }.
 * For PATIENT sessions `patientId` may be a dependent; the resolved id is returned.
 */
export async function authorizeClinicalRead(session, patientId, request = null) {
  const role = (session?.user?.role || '').toUpperCase();

  if (role === 'PATIENT') {
    const r = await resolveActingPatientId(session, patientId);
    if (r.error) return { ok: false, status: r.status, error: r.error };
    return { ok: true, via: 'SELF', patientId: r.patientId };
  }
  if (!patientId) return { ok: false, status: 400, error: 'patientId is required' };

  if (role === 'NURSE') return { ok: true, via: 'STAFF', patientId };

  if (role === 'DOCTOR') {
    if (await doctorHasCareRelationship(session, patientId)) {
      return { ok: true, via: 'CARE_RELATIONSHIP', patientId };
    }
    const consent = await verifyPatientAccess(session.user, patientId, 'CLINICAL', false);
    if (consent.authorized) return { ok: true, via: 'CONSENT', patientId };

    // Emergency override: only with a written reason; patient is told afterwards.
    const reason = (request?.headers?.get(BREAK_GLASS_HEADER) || '').trim();
    if (reason.length >= MIN_REASON_LEN) {
      await recordBreakGlass(session, patientId, reason);
      return { ok: true, via: 'BREAK_GLASS', patientId };
    }
    return {
      ok: false, status: 403, breakGlassAvailable: true,
      error: 'No care relationship or active consent for this patient. In a genuine emergency, send a break-glass reason.',
    };
  }

  return { ok: false, status: 403, error: 'Forbidden: your role cannot read clinical records.' };
}

async function recordBreakGlass(session, patientId, reason) {
  const who = session.user.name || 'A doctor';
  await logAudit(
    session.user.doctorId || session.user.id, who, 'DOCTOR',
    'EMERGENCY_CONSENT_BYPASS', patientId, { reason, at: new Date().toISOString() }
  );
  // The patient must be able to see that their record was opened in an emergency.
  await withRLSContext(session, (tx) =>
    tx.message.createMany({
      data: [{
        patientId,
        channel: 'APP',
        content: `Emergency access: ${who} opened your medical record without prior consent. Reason given: "${reason}". If this is unexpected, contact the clinic.`,
        deliveryStatus: 'DELIVERED',
      }],
    })
  ).catch((e) => console.error('[break-glass] patient notice failed:', e?.message));
  await notify(channels.patient(patientId), 'message-received', { kind: 'BREAK_GLASS' });
}

/** Guard for "a doctor may act on this visit". */
export function doctorOwnsVisit(session, visit) {
  return !!visit && !!session?.user?.doctorId && visit.doctorId === session.user.doctorId;
}

export { events };
