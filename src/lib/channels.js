/**
 * lib/channels.js — Pusher channel + event names, shared by server and client.
 * Every channel is PRIVATE (prefix `private-`): Pusher will not let a browser
 * subscribe until /api/pusher/auth approves it for that session.
 * Payloads must never carry clinical text — ids and status only; clients refetch
 * through the authorised REST endpoints.
 */
export const channels = {
  queue: () => 'private-hospital-queue',
  patient: (id) => `private-patient-${id}`,
  doctor: (id) => `private-doctor-${id}`,
};

export const events = {
  QUEUE_UPDATED: 'queue-updated',
};
