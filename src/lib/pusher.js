import PusherServer from 'pusher';
import PusherClient from 'pusher-js';

// ── Server ───────────────────────────────────────────────────────────────────
// Falls back to a harmless stub when keys are missing so local dev still works
// (the client then polls — see useHospitalStore).
export const pusherServer = process.env.PUSHER_APP_ID
  ? new PusherServer({
      appId: process.env.PUSHER_APP_ID,
      key: process.env.PUSHER_KEY,
      secret: process.env.PUSHER_SECRET,
      cluster: process.env.PUSHER_CLUSTER || 'ap2', // ap2 = Mumbai
      useTLS: true,
    })
  : {
      trigger: async () => console.log('Pusher keys missing. Trigger simulated.'),
      authorizeChannel: () => { throw new Error('Pusher not configured'); },
    };

/** Fire-and-forget notification. Never lets a Pusher outage fail a clinical write. */
export async function notify(channel, event, payload = {}) {
  try {
    await pusherServer.trigger(channel, event, payload);
  } catch (e) {
    console.error(`[pusher] ${event} on ${channel} failed:`, e?.message || e);
  }
}

// ── Client ───────────────────────────────────────────────────────────────────
let clientInstance = null;
export const getPusherClient = () => {
  if (typeof window === 'undefined') return null;

  if (!process.env.NEXT_PUBLIC_PUSHER_KEY) {
    console.warn('Pusher keys missing. Polling fallback should be active.');
    return {
      subscribe: () => ({ bind: () => {}, unbind: () => {} }),
      unsubscribe: () => {},
    };
  }
  if (!clientInstance) {
    clientInstance = new PusherClient(process.env.NEXT_PUBLIC_PUSHER_KEY, {
      cluster: process.env.NEXT_PUBLIC_PUSHER_CLUSTER || 'ap2',
      // Private channels: the browser must be authorised by our own endpoint.
      channelAuthorization: { endpoint: '/api/pusher/auth', transport: 'ajax' },
    });
  }
  return clientInstance;
};
