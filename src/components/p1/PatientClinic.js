'use client';
import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { channels } from '@/lib/channels';
import { api, useApi, useToast, Card, Btn, Badge, Alert, Empty, Spinner, Tabs, fmtDate, fmtTime, fmtDateTime, inr, ageOf } from './kit';
import { ResultView } from './DoctorConsole';

export default function PatientClinic({ session }) {
  const own = session?.user?.patientId;
  const fam = useApi('/api/family');
  const [pid, setPid] = useState(null);
  const [tab, setTab] = useState('today');
  const active = pid || own;
  const profiles = useMemo(() => [{ id: own, name: 'Me', relationship: 'SELF' }, ...(fam.data || []).map((f) => ({ id: f.id, name: f.name, relationship: f.relationship }))], [own, fam.data]);
  if (!own) return <div className="p1"><Alert kind="bad">Your login isn’t linked to a patient profile. Please ask the clinic front desk.</Alert></div>;
  const who = profiles.find((p) => p.id === active);
  const q = active === own ? '' : `?patientId=${active}`;

  return (
    <div className="p1" style={{ maxWidth: 860, margin: '0 auto' }}>
      {profiles.length > 1 && (
        <div className="p1-row" style={{ marginBottom: 10 }} role="radiogroup" aria-label="Whose health?">
          {profiles.map((p) => <button key={p.id} role="radio" aria-checked={p.id === active} className={`p1-btn ${p.id === active ? 'primary' : ''}`} onClick={() => setPid(p.id)}>{p.name}{p.relationship !== 'SELF' ? ` (${p.relationship.toLowerCase()})` : ''}</button>)}
        </div>
      )}
      {active !== own && <Alert kind="ok">You are viewing and acting for <b>{who?.name}</b>.</Alert>}
      <Tabs value={tab} onChange={setTab} tabs={[['today', 'Today'], ['rx', 'Medicines'], ['book', 'Appointments'], ['reports', 'Reports & vitals'], ['bills', 'Bills'], ['family', 'Family']]} />
      {tab === 'today' && <Today q={q} pid={active} />}
      {tab === 'rx' && <Medicines q={q} />}
      {tab === 'book' && <Book pid={active} own={own} name={who?.name} />}
      {tab === 'reports' && <Reports q={q} pid={active} />}
      {tab === 'bills' && <Bills q={q} />}
      {tab === 'family' && <Family fam={fam} />}
    </div>
  );
}

/* ── live token tracker ── */
function Today({ q, pid }) {
  const r = useApi(`/api/patient/queue${q}`, { pollMs: 10000, realtime: [[channels.queue(), 'queue-updated'], [channels.patient(pid), 'queue-updated']] });
  const ap = useApi(`/api/appointments?upcoming=1${q ? `&patientId=${pid}` : ''}`);
  const d = r.data;
  return (
    <div className="p1-col">
      {r.loading && !d ? <Spinner /> : r.error ? <Alert kind="bad">{r.error}</Alert> : d?.active ? (
        <Card title={`Dr ${d.doctor.name.replace(/^Dr\.?\s*/i, '')} · ${d.doctor.specialization}`}>
          {d.status === 'CONSULTING' ? <Alert kind="ok"><b>It’s your turn.</b> Please go in to the doctor now.</Alert> : (
            <div className="p1-row" style={{ gap: 28 }}>
              <div><div className="p1-mute">Your token</div><div className="p1-big" style={{ color: '#0e7490' }}>{d.tokenNumber}</div></div>
              <div><div className="p1-mute">Now serving</div><div className="p1-big">{d.nowServingToken ?? '–'}</div></div>
              <div><div className="p1-mute">People ahead</div><div className="p1-big">{d.patientsAhead}</div></div>
              <div><div className="p1-mute">Est. wait</div><div className="p1-big">{d.etaMinutes}<span style={{ fontSize: 16 }}> min</span></div></div>
            </div>
          )}
          {d.doctor.onBreak && <div style={{ marginTop: 10 }}><Alert kind="warn">The doctor is on a short break. Your place in line is safe.</Alert></div>}
          <p className="p1-mute" style={{ marginBottom: 0 }}>Estimates are based on today’s average consultation time and can change.</p>
        </Card>
      ) : <Card><Empty>You’re not in today’s queue. Check in at the front desk (show your appointment QR from the Appointments tab).</Empty></Card>}
      <Card title="Upcoming appointments">
        {!ap.data?.length ? <Empty>No upcoming appointments.</Empty> : ap.data.map((a) => <div key={a.id} className="p1-row" style={{ padding: '4px 0' }}><b>{fmtDateTime(a.scheduledAt)}</b> with {a.doctor?.name} <Badge kind={a.status === 'CHECKED_IN' ? 'ok' : 'info'}>{a.status.replace('_', ' ').toLowerCase()}</Badge></div>)}
      </Card>
    </div>
  );
}

/* ── prescriptions + medication tracker ── */
const SLOTS = ['Morning', 'Afternoon', 'Night', 'Bedtime'];
function Medicines({ q }) {
  const r = useApi(`/api/patient/prescriptions${q}`);
  const [taken, setTaken] = useState({});
  const today = new Date().toISOString().slice(0, 10);
  const key = (rx, mi, slot) => `p1.taken.${today}.${rx.visitId}.${mi}.${slot}`;
  useEffect(() => { try { const t = {}; (r.data || []).forEach((rx) => rx.medications.forEach((m, mi) => m.slots.forEach((s) => { const k = key(rx, mi, s.slot); if (localStorage.getItem(k)) t[k] = true; }))); setTaken(t); } catch {} /* eslint-disable-next-line */ }, [r.data]);
  const tick = (k) => { const v = !taken[k]; setTaken((t) => ({ ...t, [k]: v })); try { v ? localStorage.setItem(k, '1') : localStorage.removeItem(k); } catch {} };
  if (r.loading && !r.data) return <Spinner />;
  if (r.error) return <Alert kind="bad">{r.error}</Alert>;
  if (!r.data?.length) return <Card><Empty>No prescriptions yet.</Empty></Card>;
  return (
    <div className="p1-col">
      {r.data.map((rx, ri) => (
        <Card key={rx.visitId} title={`${fmtDate(rx.date)} · ${rx.doctor?.name || ''}`} right={<a className="p1-btn" href={`/api/prescriptions/${rx.visitId}/pdf`} target="_blank" rel="noreferrer">Download PDF</a>}>
          {rx.diagnosis && <div style={{ marginBottom: 6 }}><b>Diagnosis:</b> {rx.diagnosis}</div>}
          {rx.medications.map((m, mi) => (
            <div key={mi} style={{ borderTop: '1px solid #f1f5f9', padding: '8px 0' }}>
              <div><b>{m.drugName}</b> {m.strength} <span className="p1-mute">{m.form && m.form.toLowerCase()}</span></div>
              <div className="p1-mute">{m.summary}{m.notes ? ` · ${m.notes}` : ''}</div>
              {ri === 0 && <div className="p1-row" style={{ marginTop: 4 }}>{m.slots.map((s) => { const k = key(rx, mi, s.slot); return <label key={s.slot} className="p1-pill" style={{ flexDirection: 'row', cursor: 'pointer' }}><input type="checkbox" checked={!!taken[k]} onChange={() => tick(k)} /> {s.slot}{s.qty ? ` ×${s.qty}` : ''}{taken[k] ? ' ✓' : ''}</label>; })}</div>}
            </div>
          ))}
          {rx.advice && <div className="p1-mute" style={{ marginTop: 6 }}><b>Advice:</b> {rx.advice}</div>}
          <div className="p1-row" style={{ marginTop: 6 }}>
            {rx.followUpDate && <Badge kind="info">Follow-up: {fmtDate(rx.followUpDate)}</Badge>}
            {rx.referralDepartment && <Badge kind="warn">Referred to {rx.referralDepartment}</Badge>}
            <Badge kind={rx.pharmacyStatus === 'READY' ? 'ok' : ''}>Pharmacy: {String(rx.pharmacyStatus).toLowerCase()}</Badge>
          </div>
        </Card>
      ))}
      <p className="p1-mute">Ticks are saved on this phone only; they’re a reminder aid, not a medical record.</p>
    </div>
  );
}

/* ── booking + QR ── */
function Book({ pid, own, name }) {
  const [toast, toastNode] = useToast();
  const [spec, setSpec] = useState(''); const [date, setDate] = useState('');
  const todayIST = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const maxDate = new Date(Date.now() + 5.5 * 3600e3 + 30 * 864e5).toISOString().slice(0, 10);
  const docs = useApi(`/api/doctors?date=${date || todayIST}${spec ? `&specialization=${encodeURIComponent(spec)}` : ''}`);
  const mine = useApi(`/api/appointments?upcoming=1${pid !== own ? `&patientId=${pid}` : ''}`);
  const [doc, setDoc] = useState(null); const [slots, setSlots] = useState(null); const [complaint, setComplaint] = useState('');
  const [qr, setQr] = useState(null); const [resched, setResched] = useState(null);

  useEffect(() => { setSlots(null); if (!doc || !date) return; (async () => { const r = await api(`/api/appointments/slots?doctorId=${doc.id}&date=${date}`); setSlots(r.ok ? r.data : { slots: [], reason: r.error }); })(); }, [doc, date]);
  const book = async (at) => {
    if (resched) { const r = await api(`/api/appointments/${resched}`, { method: 'PATCH', body: { action: 'RESCHEDULE', scheduledAt: at } }); if (!r.ok) return toast(r.error, 'bad'); setResched(null); toast('Appointment moved'); }
    else { const r = await api('/api/appointments', { method: 'POST', body: { doctorId: doc.id, scheduledAt: at, patientId: pid, chiefComplaint: complaint } }); if (!r.ok) return toast(r.error, 'bad'); toast('Appointment booked'); }
    setDoc(null); setSlots(null); mine.reload();
  };
  const cancel = async (id) => { if (!window.confirm('Cancel this appointment?')) return; const r = await api(`/api/appointments/${id}`, { method: 'PATCH', body: { action: 'CANCEL' } }); r.ok ? (toast('Cancelled'), mine.reload()) : toast(r.error, 'bad'); };
  const showQr = async (a) => setQr({ a, img: await QRCode.toDataURL(`${a.id}:${a.qrToken}`, { margin: 1, width: 260 }) });
  const specs = docs.data?.specialties || [];

  return (
    <div className="p1-col">
      {toastNode}
      <Card title={`Your appointments${pid !== own ? ` — ${name}` : ''}`}>
        {!mine.data?.length ? <Empty>No upcoming appointments.</Empty> : mine.data.map((a) => (
          <div key={a.id} className="p1-row" style={{ justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f1f5f9' }}>
            <div><b>{fmtDateTime(a.scheduledAt)}</b> · {a.doctor?.name}<div className="p1-mute">{a.status.replace('_', ' ').toLowerCase()}{a.chiefComplaint ? ` · ${a.chiefComplaint}` : ''}</div></div>
            {a.status !== 'CHECKED_IN' && <div className="p1-row">
              <Btn onClick={() => showQr(a)}>QR check-in</Btn>
              <Btn onClick={() => { setResched(a.id); setDoc(a.doctor); }}>Reschedule</Btn>
              <Btn kind="danger" onClick={() => cancel(a.id)}>Cancel</Btn></div>}
          </div>
        ))}
      </Card>
      {qr && <Card title="Show this at the front desk" right={<Btn onClick={() => setQr(null)}>Close</Btn>}><div style={{ textAlign: 'center' }}><img src={qr.img} alt="Check-in QR code" width="240" height="240" /><div className="p1-mute">{fmtDateTime(qr.a.scheduledAt)} · {qr.a.doctor?.name}</div></div></Card>}

      <Card title={resched ? 'Pick a new time' : 'Book an appointment'} right={resched && <Btn onClick={() => { setResched(null); setDoc(null); }}>Cancel reschedule</Btn>}>
        <div className="p1-row">
          <label>Specialty<select value={spec} onChange={(e) => { setSpec(e.target.value); setDoc(null); }}><option value="">All</option>{specs.map((s) => <option key={s}>{s}</option>)}</select></label>
          <label>Date<input type="date" min={todayIST} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
        {!resched && (docs.data?.doctors || []).map((d) => (
          <div key={d.id} className="p1-qitem" style={{ marginTop: 8, borderColor: doc?.id === d.id ? '#0f766e' : undefined }}>
            <div style={{ flex: 1 }}><b>{d.name}</b> <span className="p1-mute">{d.specialization}</span>
              <div className="p1-mute">{d.consultationFee ? `${inr(d.consultationFee)} · ` : ''}{d.teleconsultEnabled ? 'Teleconsult available · ' : ''}{d.freeSlotCount != null ? (d.freeSlotCount ? `${d.freeSlotCount} slots free, first ${d.firstFreeSlot}` : d.unavailableReason) : ''}</div></div>
            <Btn kind={doc?.id === d.id ? 'primary' : ''} onClick={() => { setDoc(d); if (!date) setDate(todayIST); }}>Choose</Btn>
          </div>
        ))}
        {doc && date && (
          <div style={{ marginTop: 12 }}>
            {!resched && <label>Reason for visit (optional)<input value={complaint} maxLength={300} onChange={(e) => setComplaint(e.target.value)} style={{ width: '100%' }} /></label>}
            <div className="p1-mute" style={{ margin: '8px 0 4px' }}>{doc.name} · {fmtDate(date)}</div>
            {!slots ? <Spinner /> : !slots.slots.length ? <Alert kind="warn">{slots.reason || 'No free slots on this date.'}</Alert> : (
              <div className="p1-row">{slots.slots.map((s) => <Btn key={s.at} onClick={() => book(s.at)}>{s.label}</Btn>)}</div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

/* ── reports + vitals ── */
function Reports({ q, pid }) {
  const labs = useApi(`/api/lab-reports${q ? `?patientId=${pid}` : ''}`);
  const vit = useApi(`/api/vitals?limit=60${q ? `&patientId=${pid}` : ''}`);
  const [toast, toastNode] = useToast();
  const [f, setF] = useState({ bp_systolic: '', bp_diastolic: '', heartRate: '', glucose: '', weight: '', spo2: '', temperature: '' });
  const rows = vit.data?.data || [];
  const add = async () => {
    const body = { patientId: pid }; Object.entries(f).forEach(([k, v]) => { if (v !== '') body[k] = Number(v); });
    const r = await api('/api/vitals', { method: 'POST', body });
    r.ok ? (toast('Reading saved'), setF(Object.fromEntries(Object.keys(f).map((k) => [k, '']))), vit.reload()) : toast(r.error, 'bad');
  };
  const F = (k, l, w = 80) => <label>{l}<input type="number" step="any" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={{ width: w }} /></label>;
  return (
    <div className="p1-col">
      {toastNode}
      <Card title="Verified reports">
        {labs.loading && !labs.data ? <Spinner /> : labs.error ? <Alert kind="bad">{labs.error}</Alert> : !labs.data?.length ? <Empty>No reports yet. Results appear here once your doctor has reviewed them.</Empty> : labs.data.map((l) => (
          <div key={l.id} style={{ borderTop: '1px solid #f1f5f9', padding: '8px 0' }}>
            <div className="p1-row"><b>{l.testName}</b><span className="p1-mute">{fmtDate(l.createdAt)}</span>{l.severity !== 'NORMAL' && <Badge kind={l.severity === 'CRITICAL' ? 'bad' : 'warn'}>needs attention</Badge>}</div>
            <ResultView raw={l.rawData} />
          </div>
        ))}
      </Card>
      <Card title="Vitals">
        <div className="p1-row" style={{ alignItems: 'flex-end' }}>
          {F('bp_systolic', 'BP sys')}{F('bp_diastolic', 'BP dia')}{F('heartRate', 'Pulse')}{F('spo2', 'SpO₂ %')}{F('temperature', 'Temp °C')}{F('glucose', 'Sugar mg/dL', 100)}{F('weight', 'Weight kg')}
          <Btn kind="primary" onClick={add}>Add reading</Btn>
        </div>
        {rows.length > 1 && <Trend rows={rows} />}
        <table className="p1-table" style={{ marginTop: 10 }}>
          <thead><tr><th>When</th><th>BP</th><th>Pulse</th><th>SpO₂</th><th>Temp</th><th>Sugar</th><th>Wt</th></tr></thead>
          <tbody>{rows.slice(0, 15).map((v) => <tr key={v.id}><td>{fmtDateTime(v.measuredAt)}{v.source === 'NURSE' ? ' (clinic)' : ''}</td><td>{v.bp_systolic ? `${v.bp_systolic}/${v.bp_diastolic}` : '–'}</td><td>{v.heartRate ?? '–'}</td><td>{v.spo2 ?? '–'}</td><td>{v.temperature ?? '–'}</td><td>{v.glucose ?? '–'}</td><td>{v.weight ?? '–'}</td></tr>)}</tbody>
        </table>
      </Card>
    </div>
  );
}
function Trend({ rows }) {
  const series = [['Systolic BP', 'bp_systolic', '#0f766e'], ['Pulse', 'heartRate', '#b45309'], ['Sugar', 'glucose', '#7c3aed'], ['Weight', 'weight', '#1d4ed8']]
    .map(([n, k, c]) => [n, c, rows.filter((r) => r[k] != null).reverse().map((r) => r[k])]).filter(([, , v]) => v.length > 1);
  if (!series.length) return null;
  return (
    <div className="p1-row" style={{ marginTop: 10, gap: 18 }}>
      {series.map(([n, c, v]) => {
        const min = Math.min(...v), max = Math.max(...v), span = max - min || 1;
        const pts = v.map((y, i) => `${(i / (v.length - 1)) * 160},${44 - ((y - min) / span) * 40}`).join(' ');
        return <div key={n}><div className="p1-mute">{n}: {v[v.length - 1]} <span>({min}–{max})</span></div><svg width="160" height="48" role="img" aria-label={`${n} trend`}><polyline fill="none" stroke={c} strokeWidth="2" points={pts} /></svg></div>;
      })}
    </div>
  );
}

/* ── bills ── */
function Bills({ q }) {
  const r = useApi(`/api/patient/invoices${q}`);
  if (r.loading && !r.data) return <Spinner />;
  if (r.error) return <Alert kind="bad">{r.error}</Alert>;
  if (!r.data?.length) return <Card><Empty>No bills yet.</Empty></Card>;
  return (
    <div className="p1-col">
      {r.data.map((b) => (
        <Card key={b.id} title={`${fmtDate(b.date)} · ${b.doctor}`} right={<Badge kind={b.paymentStatus === 'PAID' ? 'ok' : 'warn'}>{b.paymentStatus === 'PAID' ? 'Paid' : 'Payment due'}</Badge>}>
          <table className="p1-table"><tbody>
            {(b.lineItems || []).map((l, i) => <tr key={i}><td>{l.description}</td><td style={{ textAlign: 'right' }}>{l.amount ? inr(l.amount) : 'Included'}</td></tr>)}
            <tr><td><b>Total</b></td><td style={{ textAlign: 'right' }}><b>{inr(b.amount)}</b></td></tr>
          </tbody></table>
          <div className="p1-row" style={{ marginTop: 6 }}>
            {b.paidAt && <span className="p1-mute">Paid {fmtDateTime(b.paidAt)} by {String(b.paymentMethod || '').toLowerCase()}</span>}
            {b.insurance && <Badge kind="info">Insurance ({b.insurance.provider || 'TPA'}): claim {String(b.insurance.claimStatus).toLowerCase()}</Badge>}
            {b.paymentStatus !== 'PAID' && <span className="p1-mute">Pay at the clinic counter (cash / UPI / card). Online payment is coming soon.</span>}
          </div>
        </Card>
      ))}
    </div>
  );
}

/* ── family ── */
function Family({ fam }) {
  const [toast, toastNode] = useToast();
  const [f, setF] = useState({ name: '', dob: '', relationship: 'CHILD', gender: '' });
  const add = async () => {
    const r = await api('/api/family', { method: 'POST', body: { ...f, gender: f.gender || undefined } });
    r.ok ? (toast('Family member added'), setF({ name: '', dob: '', relationship: 'CHILD', gender: '' }), fam.reload()) : toast(r.error, 'bad');
  };
  const del = async (m) => { if (!window.confirm(`Remove ${m.name} from your family list?`)) return; const r = await api(`/api/family?linkId=${m.linkId}`, { method: 'DELETE' }); r.ok ? fam.reload() : toast(r.error, 'bad'); };
  return (
    <div className="p1-col">
      {toastNode}
      <Card title="Family profiles">
        {!fam.data?.length ? <Empty>No family members added.</Empty> : fam.data.map((m) => (
          <div key={m.id} className="p1-row" style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f1f5f9' }}>
            <div><b>{m.name}</b> <span className="p1-mute">{m.relationship.toLowerCase()} · {ageOf(m.dob)}y</span></div>
            <Btn kind="danger" onClick={() => del(m)}>Remove</Btn>
          </div>
        ))}
      </Card>
      <Card title="Add a family member">
        <div className="p1-row" style={{ alignItems: 'flex-end' }}>
          <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label>Date of birth<input type="date" value={f.dob} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setF({ ...f, dob: e.target.value })} /></label>
          <label>Relationship<select value={f.relationship} onChange={(e) => setF({ ...f, relationship: e.target.value })}>{['CHILD', 'PARENT', 'SPOUSE', 'OTHER'].map((r) => <option key={r} value={r}>{r.toLowerCase()}</option>)}</select></label>
          <label>Gender<select value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}><option value="">–</option><option value="MALE">Male</option><option value="FEMALE">Female</option><option value="OTHER">Other</option></select></label>
          <Btn kind="primary" onClick={add} disabled={!f.name || !f.dob}>Add</Btn>
        </div>
        <p className="p1-mute">Add children or dependants you care for. Adults with their own phone should have their own login.</p>
      </Card>
    </div>
  );
}
