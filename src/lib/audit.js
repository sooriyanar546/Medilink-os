import prisma from './prisma.js';

/**
 * Append an audit entry.
 *
 * Uses createMany (INSERT without RETURNING): the audit table is append-only and
 * readable by ADMIN only, so under row-level security a plain `create` (which
 * RETURNS the row) would be rejected for every non-admin caller and the entry
 * would silently never be written.
 *
 * Callers do not await-fail on audit errors (a clinical action should not be
 * rolled back because the log is down) but every failure is logged loudly so it
 * shows up in Sentry/Vercel logs and can be alerted on.
 */
export async function logAudit(userId, userName, role, action, patientId = null, details = null) {
  try {
    await prisma.auditLog.createMany({
      data: [{
        userId: String(userId ?? 'unknown'),
        userName: userName ?? null,
        role: role ?? null,
        action,
        patientId,
        details: details || {},
      }],
    });
  } catch (error) {
    console.error('[AUDIT-WRITE-FAILED]', action, patientId, error?.message || error);
  }
}
