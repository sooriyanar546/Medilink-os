import { NextResponse } from 'next/server';

// Disabled for the clinic pilot: the old kiosk was unauthenticated (anyone could look up or register
// patients by phone number). Check-in is now done by the front desk: POST /api/appointments/[id]/checkin
// (QR scan) or POST /api/visits (walk-in), both NURSE/ADMIN only.
export async function POST() {
  return NextResponse.json({ error: 'Self-service kiosk is disabled. Please see the front desk.' }, { status: 410 });
}
