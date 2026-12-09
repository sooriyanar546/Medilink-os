import { withRLSContext } from '@/lib/rlsContext';
import { notify } from '@/lib/pusher';
import { channels } from '@/lib/channels';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';

// GET /api/pharmacy — signed prescriptions: pharmacist/admin see all, patient sees own.
export const GET = guarded(['PATIENT', 'PHARMACIST', 'ADMIN'], async (request, session) => {
  const role = (session.user.role || '').toUpperCase();
  const where = { status: 'SIGNED', NOT: { medications: { equals: [] } } };
  if (role === 'PATIENT') {
    if (!session.user.patientId) return fail('Patient ID missing from session', 400);
    where.visit = { patientId: session.user.patientId };
  }
  const notes = await withRLSContext(session, (tx) =>
    tx.clinicalNote.findMany({
      where,
      include: { visit: { include: {
        patient: { select: { id: true, name: true, phone: true } },
        doctor: { select: { id: true, name: true } },
      } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }));
  return ok(notes);
});

const STATUSES = ['PENDING', 'PREPARING', 'READY', 'DISPENSED'];

// PATCH /api/pharmacy — { noteId, pharmacyStatus }
export const PATCH = guarded(['PHARMACIST', 'ADMIN'], async (request, session) => {
  const { noteId, pharmacyStatus } = await readBody(request);
  if (!noteId || !STATUSES.includes(pharmacyStatus)) return fail('noteId and a valid pharmacyStatus are required.');

  const note = await withRLSContext(session, async (tx) => {
    const n = await tx.clinicalNote.findUnique({ where: { id: noteId }, select: { id: true, status: true, visit: { select: { patientId: true } } } });
    if (!n) return null;
    if (n.status !== 'SIGNED') return 'UNSIGNED';
    await tx.clinicalNote.update({ where: { id: noteId }, data: { pharmacyStatus } });
    return n;
  });
  if (!note) return fail('Prescription not found', 404);
  if (note === 'UNSIGNED') return fail('Only signed prescriptions can be dispensed.', 409);

  const patientId = note.visit.patientId;
  await logAudit(session.user.id, session.user.name || 'Pharmacy', (session.user.role || '').toUpperCase(),
    `PHARMACY_${pharmacyStatus}`, patientId, { noteId }).catch(console.error);
  if (pharmacyStatus === 'READY') await notify(channels.patient(patientId), 'prescription-ready', { noteId });
  await notify(channels.queue(), 'pharmacy-updated', {});
  return ok({ success: true });
});
