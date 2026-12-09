import { NextResponse } from 'next/server';

// Disabled for the clinic pilot. The old handler accepted unsigned requests, trusted any "From" number
// and fell back to a hard-coded demo patient. WhatsApp/Twilio returns in a later phase WITH signature
// verification (X-Twilio-Signature) and no fallback patient.
export async function POST() {
  return NextResponse.json({ error: 'WhatsApp integration is not enabled.' }, { status: 410 });
}
