import crypto from 'crypto';
import { withRLSContext } from '@/lib/rlsContext';
import prisma from '@/lib/prisma';
import { logAudit } from '@/lib/audit';
import { guarded, ok, fail, readBody } from '@/lib/http';
import { isValidDateStr, clinicDateString } from '@/lib/time';

const RELATIONSHIPS = ['CHILD', 'PARENT', 'SPOUSE', 'OTHER'];
const GENDERS = ['MALE', 'FEMALE', 'OTHER'];
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const MAX_DEPENDENTS = 10;

// GET /api/family — dependent profiles under this login (children, elderly parents…)
export const GET = guarded(['PATIENT'], async (request, session) => {
  const own = session.user.patientId;
  if (!own) return fail('No patient profile linked to this account.', 400);
  const links = await withRLSContext(session, (tx) => tx.familyLink.findMany({
    where: { guardianPatientId: own }, orderBy: { createdAt: 'asc' },
    include: { dependent: { select: { id: true, name: true, dob: true, gender: true, bloodGroup: true, knownAllergies: true } } },
  }));
  return ok(links.map((l) => ({ linkId: l.id, relationship: l.relationship, ...l.dependent })));
});

// POST /api/family — create a dependent profile managed by this login.
// (Linking an EXISTING patient's record is deliberately not possible: that would let anyone who
//  guesses an id read someone else's records. Adults with their own account share via consent.)
export const POST = guarded(['PATIENT'], async (request, session) => {
  const own = session.user.patientId;
  if (!own) return fail('No patient profile linked to this account.', 400);
  const b = await readBody(request);

  const name = String(b.name ?? '').trim();
  if (name.length < 2 || name.length > 80) return fail('Name must be 2–80 characters.', 400);
  if (!isValidDateStr(b.dob) || b.dob > clinicDateString() || b.dob < '1900-01-01') return fail('Enter a valid date of birth (YYYY-MM-DD).', 400);
  const relationship = String(b.relationship ?? '').toUpperCase();
  if (!RELATIONSHIPS.includes(relationship)) return fail(`Relationship must be one of ${RELATIONSHIPS.join(', ')}.`, 400);
  const gender = b.gender ? String(b.gender).toUpperCase() : null;
  if (gender && !GENDERS.includes(gender)) return fail('Gender must be MALE, FEMALE or OTHER.', 400);
  const bloodGroup = b.bloodGroup ? String(b.bloodGroup).toUpperCase() : null;
  if (bloodGroup && !BLOOD.includes(bloodGroup)) return fail('Unknown blood group.', 400);
  const allergies = Array.isArray(b.knownAllergies) ? b.knownAllergies.map((a) => String(a).trim().slice(0, 60)).filter(Boolean).slice(0, 30) : [];

  const count = await prisma.familyLink.count({ where: { guardianPatientId: own } });
  if (count >= MAX_DEPENDENTS) return fail(`You can manage up to ${MAX_DEPENDENTS} profiles.`, 409);

  const id = crypto.randomUUID();
  await withRLSContext(session, async (tx) => {
    // createMany (no RETURNING): the new row is not yet visible to the guardian until the link exists.
    await tx.patient.createMany({ data: [{ id, name, dob: new Date(`${b.dob}T00:00:00Z`), gender, bloodGroup, knownAllergies: allergies, phone: null }] });
    await tx.familyLink.create({ data: { guardianPatientId: own, dependentPatientId: id, relationship } });
  });
  await logAudit(session.user.id, session.user.name || 'Patient', 'PATIENT', 'FAMILY_PROFILE_CREATED', id, { guardianPatientId: own, relationship });
  return ok({ success: true, patientId: id, name, relationship }, 201);
});

// DELETE /api/family?linkId= — stop managing a profile. The medical record itself is retained.
export const DELETE = guarded(['PATIENT'], async (request, session) => {
  const own = session.user.patientId;
  const linkId = new URL(request.url).searchParams.get('linkId');
  if (!linkId) return fail('linkId is required', 400);
  const link = await prisma.familyLink.findUnique({ where: { id: linkId } });
  if (!link || link.guardianPatientId !== own) return fail('Profile link not found.', 404);
  await prisma.familyLink.delete({ where: { id: linkId } });
  await logAudit(session.user.id, session.user.name || 'Patient', 'PATIENT', 'FAMILY_PROFILE_UNLINKED', link.dependentPatientId, { guardianPatientId: own });
  return ok();
});
