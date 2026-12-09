/**
 * lib/http.js — small helpers so route handlers stay short and consistent.
 */
import { NextResponse } from 'next/server';
import { withRoleGuard } from '@/lib/withRoleGuard';

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
export const fail = (error, status = 400, extra = {}) => NextResponse.json({ error, ...extra }, { status });
export const ok = (body = { success: true }, status = 200) => NextResponse.json(body, { status });

export async function readBody(request) {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  } catch { return {}; }
}

/** withRoleGuard + uniform error handling (HttpError -> its status; anything else -> 500, logged). */
export function guarded(roles, handler) {
  return withRoleGuard(roles, async (request, session, ctx) => {
    try {
      return await handler(request, session, ctx);
    } catch (e) {
      if (e instanceof HttpError) return fail(e.message, e.status, e.extra);
      if (e?.code === 'P2002') return fail('That record already exists or the slot was just taken.', 409);
      if (e?.code === 'P2025') return fail('Record not found.', 404);
      if (e?.code === 'P2003') return fail('A referenced record does not exist.', 404);
      console.error(`[${request.method} ${new URL(request.url).pathname}]`, e);
      return fail('Something went wrong. Please try again.', 500);
    }
  });
}

export const ALL_ROLES = ['PATIENT', 'DOCTOR', 'ADMIN', 'NURSE', 'PHARMACIST', 'CASHIER'];
export const STAFF_CLINICAL = ['DOCTOR', 'NURSE'];
