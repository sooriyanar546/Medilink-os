import { withRLSContext } from '@/lib/rlsContext';
import { logAudit } from '@/lib/audit';
import { guarded, ok, HttpError } from '@/lib/http';
import { doctorHasCareRelationship } from '@/lib/access';
import { notify } from '@/lib/pusher';
import { channels } from '@/lib/channels';

// POST /api/lab-reports/[id]/verify — the doctor signs off a result; only then does the patient see it.
export const POST = guarded(['DOCTOR'], async (request, session, ctx) => {
  const { id } = await ctx.params;
  const r = await withRLSContext(session, async (tx) => {
    const rep = await tx.labReport.findUnique({ where: { id } });
    if (!rep) throw new HttpError(404, 'Lab report not found');
    if (rep.isOrdered || !rep.resultedAt) throw new HttpError(409, 'No result has been entered yet.');
    if (rep.verifiedAt) return rep; // idempotent
    if (!(await doctorHasCareRelationship(session, rep.patientId))) throw new HttpError(403, 'You do not treat this patient.');
    const updated = await tx.labReport.update({ where: { id }, data: { verifiedAt: new Date(), verifiedBy: session.user.id } });
    await tx.message.createMany({ data: [{ patientId: rep.patientId, channel: 'APP', deliveryStatus: 'DELIVERED',
      content: `Your ${rep.testName} report is ready. Open Reports to view it.` }] });
    return updated;
  });
  await logAudit(session.user.id, session.user.name || 'Doctor', 'DOCTOR', 'LAB_REPORT_VERIFIED', r.patientId, { labReportId: id, severity: r.severity });
  await notify(channels.patient(r.patientId), 'lab-result-ready', { labReportId: id });
  return ok({ success: true, labReport: r });
});
