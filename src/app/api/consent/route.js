import { NextResponse } from 'next/server';
import { withAuth, withRoleGuard } from '@/lib/withRoleGuard';
import { withRLSContext } from '@/lib/rlsContext';
import prisma from '@/lib/prisma';
import { generateConsentToken } from '@/lib/consent';
import { logAudit } from '@/lib/audit';
import { notify } from '@/lib/pusher';
import { channels } from '@/lib/channels';
import { resolveActingPatientId } from '@/lib/access';

// GET: Retrieve consents
export const GET = withAuth(async (request, session) => {
  try {
    const role = (session.user.role || '').toUpperCase();
    const patientId = session.user.patientId;
    const doctorId = session.user.doctorId;

    let consents = [];

    consents = await withRLSContext(session, async (tx) => {
      if (role === 'PATIENT' && patientId) {
        return tx.patientConsent.findMany({
          where: { patientId },
          orderBy: { createdAt: 'desc' }
        });
      } else if (role === 'DOCTOR' && doctorId) {
        return tx.patientConsent.findMany({
          where: {
            OR: [
              { accessorId: doctorId },
              { accessorId: '*' }
            ],
            status: 'ACTIVE',
            expiresAt: { gt: new Date() }
          },
          orderBy: { createdAt: 'desc' }
        });
      } else if (role === 'ADMIN') {
        return tx.patientConsent.findMany({
          orderBy: { createdAt: 'desc' }
        });
      } else {
        // General user or cashier, check consents granted to their user ID
        return tx.patientConsent.findMany({
          where: {
            accessorId: session.user.id
          },
          orderBy: { createdAt: 'desc' }
        });
      }
    });

    return NextResponse.json(consents);
  } catch (error) {
    console.error('GET /api/consent error:', error);
    return NextResponse.json({ error: 'Failed to fetch consents' }, { status: 500 });
  }
});

// POST: Create and sign new consent
// Only Patients, Doctors and Admins can create consent.
export const POST = withRoleGuard(['PATIENT'], async (request, session) => {
  try {
    const { patientId, accessorId, accessorRole, accessLevel, durationHours } = await request.json();

    if (!patientId || !accessorId || !accessorRole || !accessLevel) {
      return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
    }

    const sessionRole = (session.user.role || '').toUpperCase();
    // Only the patient (or the guardian of a dependent) can grant access to their record.
    const acting = await resolveActingPatientId(session, patientId);
    if (acting.error) {
      return NextResponse.json({ error: 'Forbidden: Cannot grant consent for another patient' }, { status: 403 });
    }
    const hours = Math.min(Math.max(parseInt(durationHours) || 24, 1), 72);
    if (!['DOCTOR', 'NURSE'].includes(String(accessorRole).toUpperCase()) || !['CLINICAL', 'MEDICATION', 'BILLING'].includes(String(accessLevel).toUpperCase())) {
      return NextResponse.json({ error: 'accessorRole must be DOCTOR/NURSE and accessLevel CLINICAL/MEDICATION/BILLING' }, { status: 400 });
    }
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + hours);

    // Generate cryptographic verification signature (HMAC)
    const token = generateConsentToken(patientId, accessorId, accessorRole, accessLevel, expiresAt);

    const consent = await withRLSContext(session, async (tx) => {
      return tx.patientConsent.create({
        data: {
          patientId,
          accessorId,
          accessorRole: accessorRole.toUpperCase(),
          accessLevel: accessLevel.toUpperCase(),
          consentToken: token,
          expiresAt,
          status: 'ACTIVE'
        }
      });
    });

    // Write to audit ledger
    await logAudit(
      session.user.id,
      session.user.name || 'System User',
      sessionRole,
      'PATIENT_GRANTED_CONSENT',
      patientId,
      {
        accessorId,
        accessorRole,
        accessLevel,
        expiresAt: expiresAt.toISOString(),
        consentId: consent.id
      }
    ).catch(e => console.error('Failed to log consent grant audit:', e));

    // Pusher real-time update trigger
    await notify(channels.patient(patientId), 'consent-updated', { status: 'ACTIVE' });
    if (accessorId !== '*') await notify(channels.doctor(accessorId), 'consent-granted', { patientId });

    return NextResponse.json({ success: true, consent }, { status: 201 });
  } catch (error) {
    console.error('POST /api/consent error:', error);
    return NextResponse.json({ error: 'Failed to create consent' }, { status: 500 });
  }
});

// PATCH: Revoke consent
export const PATCH = withAuth(async (request, session) => {
  try {
    const { consentId, action } = await request.json();

    if (!consentId || action !== 'REVOKE') {
      return NextResponse.json({ error: 'consentId and action = "REVOKE" are required' }, { status: 400 });
    }

    const consent = await withRLSContext(session, (tx) => tx.patientConsent.findUnique({
      where: { id: consentId }
    }));

    if (!consent) {
      return NextResponse.json({ error: 'Consent record not found' }, { status: 404 });
    }

    const sessionRole = (session.user.role || '').toUpperCase();
    
    // Authorization: Only the patient themselves or an Admin can revoke
    if (sessionRole === 'PATIENT') {
      const r = await resolveActingPatientId(session, consent.patientId);
      if (r.error) return NextResponse.json({ error: 'Forbidden: Cannot revoke another patient\'s consent' }, { status: 403 });
    } else if (sessionRole !== 'ADMIN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const updatedConsent = await withRLSContext(session, async (tx) => {
      return tx.patientConsent.update({
        where: { id: consentId },
        data: {
          status: 'REVOKED',
          revokedAt: new Date()
        }
      });
    });

    // Write to audit ledger
    await logAudit(
      session.user.id,
      session.user.name || 'System User',
      sessionRole,
      'PATIENT_REVOKED_CONSENT',
      consent.patientId,
      {
        accessorId: consent.accessorId,
        accessorRole: consent.accessorRole,
        accessLevel: consent.accessLevel,
        consentId: consent.id
      }
    ).catch(e => console.error('Failed to log consent revoke audit:', e));

    // Pusher update trigger
    await notify(channels.patient(consent.patientId), 'consent-updated', { status: 'REVOKED' });
    if (consent.accessorId !== '*') await notify(channels.doctor(consent.accessorId), 'consent-revoked', { patientId: consent.patientId });

    return NextResponse.json({ success: true, consent: updatedConsent });
  } catch (error) {
    console.error('PATCH /api/consent error:', error);
    return NextResponse.json({ error: 'Failed to revoke consent' }, { status: 500 });
  }
});

