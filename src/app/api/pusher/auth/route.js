import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { pusherServer } from '@/lib/pusher';
import { channels } from '@/lib/channels';
import { resolveActingPatientId, doctorHasCareRelationship } from '@/lib/access';

// POST /api/pusher/auth — Pusher calls this (form-encoded) before letting a browser join a private channel.
export async function POST(request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const form = await request.formData().catch(() => null);
  const socketId = form?.get('socket_id');
  const channel = form?.get('channel_name');
  if (typeof socketId !== 'string' || typeof channel !== 'string') {
    return NextResponse.json({ error: 'socket_id and channel_name required' }, { status: 400 });
  }

  const role = (session.user.role || '').toUpperCase();
  let allowed = false;

  if (channel === channels.queue()) {
    allowed = true; // ids/status only; every signed-in role needs queue refreshes
  } else if (channel.startsWith('private-patient-')) {
    const pid = channel.slice('private-patient-'.length);
    if (role === 'PATIENT') allowed = !(await resolveActingPatientId(session, pid)).error;
    else if (role === 'NURSE' || role === 'ADMIN') allowed = true;
    else if (role === 'DOCTOR') allowed = await doctorHasCareRelationship(session, pid);
  } else if (channel.startsWith('private-doctor-')) {
    allowed = role === 'DOCTOR' && channel === channels.doctor(session.user.doctorId);
  }

  if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    return NextResponse.json(pusherServer.authorizeChannel(socketId, channel));
  } catch {
    return NextResponse.json({ error: 'Realtime not configured' }, { status: 503 });
  }
}
