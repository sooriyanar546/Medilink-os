'use client';
import React, { useState } from 'react';
import { api, useApi, useToast, Card, Btn, Badge, Alert, Empty, Spinner, Tabs, fmtDateTime, inr } from './kit';

export default function Billing() {
  const [toast, toastNode] = useToast();
  const [tab, setTab] = useState('due');
  const r = useApi('/api/billing-claims', { pollMs: 15000 });
  const [method, setMethod] = useState({});
  const rows = (r.data || []).filter((c) => (tab === 'due' ? c.paymentStatus !== 'PAID' : c.paymentStatus === 'PAID'));
  const pay = async (c) => {
    const m = method[c.id] || 'CASH';
    if (!window.confirm(`Record ${inr(c.amount)} received by ${m.toLowerCase()} from ${c.visit?.patient?.name}?`)) return;
    const x = await api('/api/billing-claims/pay', { method: 'POST', body: { claimId: c.id, paymentMethod: m } });
    x.ok ? (toast('Payment recorded'), r.reload()) : toast(x.error, 'bad');
  };
  const total = rows.reduce((s, c) => s + (c.amount || 0), 0);
  return (
    <div className="p1">
      {toastNode}
      <Tabs value={tab} onChange={setTab} tabs={[['due', 'Payment due'], ['paid', 'Paid']]} />
      <Card title={`${rows.length} invoice${rows.length === 1 ? '' : 's'} · ${inr(total)}`}>
        {r.loading && !r.data ? <Spinner /> : r.error ? <Alert kind="bad">{r.error}</Alert> : !rows.length ? <Empty>Nothing here.</Empty> : rows.map((c) => (
          <div key={c.id} style={{ borderTop: '1px solid #f1f5f9', padding: '10px 0' }}>
            <div className="p1-row" style={{ justifyContent: 'space-between' }}>
              <div><b>{c.visit?.patient?.name}</b> <span className="p1-mute">· {c.visit?.doctor?.name} · {fmtDateTime(c.visit?.checkInAt)}</span>
                <div className="p1-mute">{(c.lineItems || []).map((l) => `${l.description}${l.amount ? ` ${inr(l.amount)}` : ''}`).join(' · ')}</div></div>
              <div className="p1-row"><b style={{ fontSize: 16 }}>{inr(c.amount)}</b>
                {c.paymentStatus === 'PAID' ? <Badge kind="ok">{String(c.paymentMethod || '').toLowerCase()} · {fmtDateTime(c.paidAt)}</Badge> : <>
                  <select value={method[c.id] || 'CASH'} onChange={(e) => setMethod({ ...method, [c.id]: e.target.value })} aria-label="Payment method">{['CASH', 'UPI', 'CARD', 'INSURANCE'].map((m) => <option key={m}>{m}</option>)}</select>
                  <Btn kind="primary" onClick={() => pay(c)}>Record payment</Btn></>}</div>
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}
