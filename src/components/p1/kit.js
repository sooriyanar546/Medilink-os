'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import './p1.css';
import { getPusherClient } from '@/lib/pusher';

/** fetch wrapper: always resolves { ok, status, data, error } (never throws). */
export async function api(path, { method = 'GET', body, headers } = {}) {
  try {
    const res = await fetch(path, {
      method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined, cache: 'no-store',
    });
    const data = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => null) : null;
    return { ok: res.ok, status: res.status, data, error: res.ok ? null : data?.error || `Request failed (${res.status})` };
  } catch {
    return { ok: false, status: 0, data: null, error: 'No connection. Please check your internet and try again.' };
  }
}

/** Load data from `path`; refresh on demand, on realtime events, and every `pollMs` as a safety net. */
export function useApi(path, { pollMs = 0, realtime = [] } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const alive = useRef(true);
  const load = useCallback(async (silent) => {
    if (!path) return;
    if (!silent) setState((s) => ({ ...s, loading: true }));
    const r = await api(path);
    if (alive.current) setState({ data: r.ok ? r.data : null, error: r.ok ? null : r.error, loading: false });
  }, [path]);
  useEffect(() => { alive.current = true; load(false); return () => { alive.current = false; }; }, [load]);
  useEffect(() => { if (!pollMs) return; const t = setInterval(() => !document.hidden && load(true), pollMs); return () => clearInterval(t); }, [pollMs, load]);
  const key = realtime.join('|');
  useEffect(() => {
    if (!realtime.length) return;
    const pusher = getPusherClient(); if (!pusher) return;
    const subs = realtime.map(([channel, event]) => { const ch = pusher.subscribe(channel); const h = () => load(true); ch.bind(event, h); return [channel, ch, event, h]; });
    return () => subs.forEach(([channel, ch, event, h]) => { try { ch.unbind(event, h); pusher.unsubscribe(channel); } catch {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, load]);
  return { ...state, reload: () => load(true) };
}

export function useToast() {
  const [t, setT] = useState(null);
  const show = useCallback((message, kind = 'ok') => { setT({ message, kind }); setTimeout(() => setT(null), 3500); }, []);
  const node = t ? <div className={`p1-toast ${t.kind === 'bad' ? 'bad' : ''}`} role="status">{t.message}</div> : null;
  return [show, node];
}

export const Card = ({ title, right, children, style }) => (
  <section className="p1-card" style={style}>
    {(title || right) && <div className="p1-row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>{title && <h3 style={{ margin: 0 }}>{title}</h3>}{right}</div>}
    {children}
  </section>
);
export const Btn = ({ kind, big, ...p }) => <button type="button" {...p} className={`p1-btn ${kind || ''} ${big ? 'big' : ''} ${p.className || ''}`} />;
export const Badge = ({ kind, children }) => <span className={`p1-badge ${kind || ''}`}>{children}</span>;
export const Alert = ({ kind = 'warn', children }) => <div className={`p1-alert ${kind}`} role={kind === 'bad' ? 'alert' : undefined}>{children}</div>;
export const Empty = ({ children }) => <div className="p1-mute" style={{ padding: '18px 4px', textAlign: 'center' }}>{children}</div>;
export const Spinner = () => <div className="p1-mute" style={{ padding: 18 }}>Loading…</div>;
export function Tabs({ tabs, value, onChange }) {
  return <div className="p1-tabs" role="tablist">{tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={value === k} className="p1-tab" onClick={() => onChange(k)}>{label}</button>)}</div>;
}

export const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '';
export const fmtTime = (d) => d ? new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }) : '';
export const fmtDateTime = (d) => d ? `${fmtDate(d)}, ${fmtTime(d)}` : '';
export const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
export const ageOf = (dob) => dob ? Math.floor((Date.now() - new Date(dob)) / 31557600000) : null;
export const minutesSince = (d) => Math.max(0, Math.round((Date.now() - new Date(d)) / 60000));
