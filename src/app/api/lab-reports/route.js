import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody, HttpError, ALL_ROLES } from '@/lib/http';
import { authorizeClinicalRead } from '@/lib/access';
import { CATEGORIES } from '@/lib/labs';
import { buildResultPayload } from '@/lib/labResult';
import { actingSession } from '@/lib/access';

// GET /api/lab-reports?patientId=&visitId=&category=
// Patients see only VERIFIED reports (own, or a dependent via ?patientId=). Doctors see all for
// patients they treat. Nurses see the pending-order worklist for result entry.
export const GET = guarded(ALL_ROLES, async (request, session) => {
  const sp = new URL(request.url).searchParams;
  const role = (session.user.role || '').toUpperCase();
  const visitId = sp.get('visitId');
  const category = sp.get('category');
  const pending = sp.get('pending') === '1';

  // Nurse worklist: every ordered-but-unresulted test (no patient needed)
  if (role === 'NURSE' && pending && !sp.get('patientId')) {
    const rows = await withRLSContext(session, (tx) => tx.labReport.findMany({
      where: { isOrdered: true, resultedAt: null }, orderBy: { orderedAt: 'asc' }, take: 200,
      include: { patient: { select: { id: true, name: true } } },
    }));
    return ok(rows);
  }

  const access = await authorizeClinicalRead(session, sp.get('patientId'), request);
  if (!access.ok) return fail(access.error, access.status, { breakGlassAvailable: access.breakGlassAvailable });
  const ctxSession = role === 'PATIENT' ? actingSession(session, access.patientId) : session;

  const where = {
    patientId: access.patientId,
    ...(visitId && { visitId }),
    ...(category && CATEGORIES.includes(category) && { category }),
    ...(role === 'PATIENT' && { verifiedAt: { not: null } }),
    ...(pending && { isOrdered: true, resultedAt: null }),
  };
  const reports = await withRLSContext(ctxSession, (tx) => tx.labReport.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 }));

  await logAudit(session.user.id, session.user.name || 'User', role, 'LAB_REPORTS_VIEWED', access.patientId,
    { count: reports.length, via: access.via });
  return ok(reports);
});

// POST /api/lab-reports — upload an EXTERNAL result (outside lab / radiology report) for a patient.
// Doctors' uploads are verified immediately; nurse uploads wait for doctor verification.
export const POST = guarded(['DOCTOR', 'NURSE'], async (request, session) => {
  const body = await readBody(request);
  const role = (session.user.role || '').toUpperCase();
  const testName = String(body.testName ?? '').trim().slice(0, 100);
  const category = CATEGORIES.includes(body.category) ? body.category : 'LAB';
  if (!body.patientId || testName.length < 2) return fail('patientId and testName are required', 400);

  const access = await authorizeClinicalRead(session, body.patientId, request);
  if (!access.ok) return fail(access.error, access.status);
  const { rawData, severity } = buildResultPayload(body, category);
  const now = new Date();

  const report = await withRLSContext(session, (tx) => tx.labReport.create({
    data: {
      patientId: body.patientId, visitId: body.visitId || null, testName, category, rawData, severity,
      resultedAt: now, resultedBy: session.user.id,
      ...(role === 'DOCTOR' && { verifiedAt: now, verifiedBy: session.user.id }),
    },
  }));
  await logAudit(session.user.id, session.user.name || 'Staff', role, 'LAB_REPORT_UPLOADED', body.patientId,
    { labReportId: report.id, testName, severity, verified: role === 'DOCTOR' });
  return ok({ success: true, labReport: report }, 201);
});

// PATCH /api/lab-reports — enter the result for an ORDERED test (doctor or lab/front-desk nurse).
// Flags (H/L) and severity are computed from the reference range entered with each value.
export const PATCH = guarded(['DOCTOR', 'NURSE'], async (request, session) => {
  const body = await readBody(request);
  const role = (session.user.role || '').toUpperCase();
  if (!body.id) return fail('id is required', 400);

  const report = await withRLSContext(session, async (tx) => {
    const r = await tx.labReport.findUnique({ where: { id: body.id } });
    if (!r) throw new HttpError(404, 'Lab report not found');
    if (r.verifiedAt) throw new HttpError(409, 'This report is verified and can no longer be changed.');
    const { rawData, severity } = buildResultPayload(body, r.category);
    const now = new Date();
    return tx.labReport.update({
      where: { id: r.id },
      data: {
        rawData, severity, isOrdered: false, resultedAt: now, resultedBy: session.user.id,
        ...(role === 'DOCTOR' && { verifiedAt: now, verifiedBy: session.user.id }),
      },
    });
  });
  await logAudit(session.user.id, session.user.name || 'Staff', role, 'LAB_RESULT_ENTERED', report.patientId,
    { labReportId: report.id, severity: report.severity, verified: !!report.verifiedAt });
  return ok({ success: true, labReport: report });
});
