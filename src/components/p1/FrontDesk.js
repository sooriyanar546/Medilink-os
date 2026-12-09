'use client';
import React, { useEffect, useRef, useState } from 'react';
import catalog from '@/data/tests.json';
import { channels, events } from '@/lib/channels';
import { api, useApi, useToast, Card, Btn, Badge, Alert, Empty, Spinner, Tabs, fmtTime, fmtDateTime, minutesSince } from './kit';

const BY_NAME = new Map(catalog.tests.map((t) => [t.name, t]));

export default function FrontDesk() {
  const [tab, setTab] = useState('checkin');
  return (
    <div className="p1">
      <Tabs value={tab} onChange={setTab} tabs={[['checkin', 'Check-in'], ['queue', 'Queue & vitals'], ['labs', 'Lab / X-ray worklist']]} />
      {tab === 'checkin' && <CheckIn />}
      {tab === 'queue' && <QueueVitals />}
      {tab === 'labs' && <LabWorklist />}
    </div>
  );
}

function CheckIn() {
  const [toast, toastNode] = useToast();
  const docs = useApi('/api/doctors');
  const todayIST = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const appts = useApi(`/api/appointments?date=${todayIST}`, { pollMs: 20000 });
  const [doctorId, setDoctorId] = useState('');
  const [term, setTerm] = useState(''); const [hits, setHits] = useState([]);
  const [reason, setReason] = useState(''); const [type, setType] = useState('NEW');
  const [scan, setScan] = useState(''); const [reg, setReg] = useState(null);
  const timer = useRef(null);
  useEffect(() => { if (!doctorId && docs.data?.doctors?.[0]) setDoctorId(docs.data.doctors[0].id); }, [docs.data, doctorId]);

  const search = (t) => { setTerm(t); clearTimeout(timer.current); if (t.trim().length < 3) return setHits([]); timer.current = setTimeout(async () => { const r = await api(`/api/patients?search=${encodeURIComponent(t.trim())}`); setHits(r.ok ? (r.data.patients || r.data) : []); }, 250); };
  const checkIn = async (patientId) => {
    const r = await api('/api/visits', { method: 'POST', body: { patientId, doctorId, reason, visitType: type } });
    if (!r.ok) return toast(r.error, 'bad');
    const v = r.data.visit || r.data;
    toast(`Checked in — token ${v.tokenNumber}`); setTerm(''); setHits([]); setReason('');
  };
  const apptCheckIn = async (id, qrToken) => {
    const r = await api(`/api/appointments/${id}/checkin`, { method: 'POST', body: qrToken ? { qrToken } : { manual: true } });
    if (!r.ok) return toast(r.error, 'bad');
    toast(`Checked in — token ${r.data?.visit?.tokenNumber ?? r.data?.tokenNumber ?? ''}`); appts.reload(); setScan('');
  };
  const onScan = (e) => { e.preventDefault(); const [id, tok] = scan.trim().split(':'); if (!id || !tok) return toast('Not a valid appointment QR', 'bad'); apptCheckIn(id, tok); };
  const register = async () => {
    const r = await api('/api/patients', { method: 'POST', body: reg });
    if (!r.ok) return toast(r.error, 'bad');
    toast('Patient registered'); const p = r.data.patient || r.data; setReg(null); checkIn(p.id);
  };

  return (
    <div className="p1-grid2">
      {toastNode}
      <Card title="Today’s appointments">
        {appts.loading && !appts.data ? <Spinner /> : !appts.data?.length ? <Empty>No appointments today.</Empty> : appts.data.map((a) => (
          <div key={a.id} className="p1-qitem">
            <div style={{ flex: 1 }}><b>{fmtTime(a.scheduledAt)}</b> {a.patient?.name}<div className="p1-mute">{a.doctor?.name}{a.chiefComplaint ? ` · ${a.chiefComplaint}` : ''}</div></div>
            {a.status === 'CHECKED_IN' ? <Badge kind="ok">Checked in</Badge> : ['PENDING', 'CONFIRMED'].includes(a.status) ? <Btn onClick={() => apptCheckIn(a.id)}>Check in</Btn> : <Badge>{a.status.toLowerCase()}</Badge>}
          </div>
        ))}
        <form onSubmit={onScan} className="p1-row" style={{ marginTop: 10 }}>
          <input placeholder="Scan / paste appointment QR" value={scan} onChange={(e) => setScan(e.target.value)} style={{ flex: 1 }} aria-label="Appointment QR" />
          <Btn kind="primary" type="submit">Check in</Btn>
        </form>
      </Card>
      <Card title="Walk-in check-in">
        <div className="p1-row">
          <label>Doctor<select value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>{(docs.data?.doctors || []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <label>Visit type<select value={type} onChange={(e) => setType(e.target.value)}><option value="NEW">New</option><option value="FOLLOWUP">Follow-up</option><option value="EMERGENCY">Emergency (front of queue)</option></select></label>
        </div>
        <label style={{ marginTop: 8 }}>Reason (optional)<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></label>
        <label style={{ marginTop: 8 }}>Find patient — name, phone or ABHA<input value={term} onChange={(e) => search(e.target.value)} placeholder="Type at least 3 characters" /></label>
        {hits.map((p) => <div key={p.id} className="p1-qitem" style={{ marginTop: 8 }}><div style={{ flex: 1 }}><b>{p.name}</b><div className="p1-mute">{p.phone || 'no phone'}</div></div><Btn kind="primary" disabled={!doctorId} onClick={() => checkIn(p.id)}>Check in</Btn></div>)}
        {term.trim().length >= 3 && !hits.length && <div style={{ marginTop: 8 }}><Empty>No match.</Empty></div>}
        <div style={{ marginTop: 10 }}>{!reg ? <Btn onClick={() => setReg({ name: '', dob: '', phone: '' })}>+ New patient</Btn> : (
          <div className="p1-row" style={{ alignItems: 'flex-end' }}>
            <label>Name<input value={reg.name} onChange={(e) => setReg({ ...reg, name: e.target.value })} /></label>
            <label>Date of birth<input type="date" value={reg.dob} onChange={(e) => setReg({ ...reg, dob: e.target.value })} /></label>
            <label>Phone<input value={reg.phone} onChange={(e) => setReg({ ...reg, phone: e.target.value })} /></label>
            <Btn kind="primary" disabled={!reg.name || !reg.dob || !reg.phone || !doctorId} onClick={register}>Register & check in</Btn>
            <Btn onClick={() => setReg(null)}>Cancel</Btn>
          </div>)}</div>
      </Card>
    </div>
  );
}

function QueueVitals() {
  const [toast, toastNode] = useToast();
  const q = useApi('/api/visits?today=1', { pollMs: 15000, realtime: [[channels.queue(), events.QUEUE_UPDATED]] });
  const [open, setOpen] = useState(null); const [v, setV] = useState({});
  const save = async () => {
    const body = {}; Object.entries(v).forEach(([k, x]) => { if (x !== '' && x != null) body[k] = Number(x); });
    const r = await api(`/api/visits/${open}/vitals`, { method: 'PATCH', body });
    r.ok ? (toast('Vitals saved'), setOpen(null), setV({}), q.reload()) : toast(r.error, 'bad');
  };
  const F = (k, l, w = 80) => <label>{l}<input type="number" step="any" value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} style={{ width: w }} /></label>;
  return (
    <Card title="Today’s queue">
      {toastNode}
      {q.loading && !q.data ? <Spinner /> : !q.data?.length ? <Empty>Nobody in the queue.</Empty> : q.data.map((x) => (
        <div key={x.id} className="p1-qitem" style={{ flexWrap: 'wrap' }}>
          <div className="p1-token">{x.tokenNumber}</div>
          <div style={{ flex: 1 }}><b>{x.patient?.name}</b> <span className="p1-mute">→ {x.doctor?.name}</span>
            <div className="p1-row" style={{ gap: 6 }}><Badge kind={x.status === 'CONSULTING' ? 'ok' : ''}>{x.status === 'CONSULTING' ? 'with doctor' : `waiting ${minutesSince(x.checkInAt)} min`}</Badge>{x.vitals ? <Badge kind="ok">vitals done</Badge> : <Badge kind="warn">vitals pending</Badge>}{x.patient?.knownAllergies?.length > 0 && <Badge kind="bad">allergy</Badge>}</div></div>
          {x.status === 'WAITING' && <Btn onClick={() => { setOpen(open === x.id ? null : x.id); setV({}); }}>{x.vitals ? 'Update vitals' : 'Take vitals'}</Btn>}
          {open === x.id && <div className="p1-row" style={{ width: '100%', alignItems: 'flex-end', marginTop: 8 }}>
            {F('bpSystolic', 'BP sys')}{F('bpDiastolic', 'BP dia')}{F('heartRate', 'Pulse')}{F('spo2', 'SpO₂ %')}{F('temperature', 'Temp °C')}{F('weight', 'Wt kg')}{F('glucose', 'Sugar', 90)}
            <Btn kind="primary" onClick={save}>Save</Btn></div>}
        </div>
      ))}
    </Card>
  );
}

function LabWorklist() {
  const [toast, toastNode] = useToast();
  const w = useApi('/api/lab-reports?pending=1', { pollMs: 20000 });
  const [open, setOpen] = useState(null); const [rows, setRows] = useState([]); const [nar, setNar] = useState({ findings: '', impression: '', critical: false });
  const start = (o) => {
    setOpen(o.id); setNar({ findings: '', impression: '', critical: false });
    const c = BY_NAME.get(o.testName);
    setRows((c?.analytes || [['Result', '']]).map(([name, unit]) => ({ name, unit, value: '', refLow: '', refHigh: '', critical: false })));
  };
  const save = async (o) => {
    const body = { id: o.id };
    if (o.category === 'RADIOLOGY') Object.assign(body, nar);
    else body.results = rows.filter((r) => r.value !== '').map((r) => ({ name: r.name, unit: r.unit, value: r.value, refLow: r.refLow === '' ? undefined : Number(r.refLow), refHigh: r.refHigh === '' ? undefined : Number(r.refHigh), critical: r.critical }));
    const r = await api('/api/lab-reports', { method: 'PATCH', body });
    r.ok ? (toast('Result entered — sent to the doctor for sign-off'), setOpen(null), w.reload()) : toast(r.error, 'bad');
  };
  const set = (i, p) => setRows((x) => x.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <Card title="Ordered tests awaiting results">
      {toastNode}
      {w.loading && !w.data ? <Spinner /> : w.error ? <Alert kind="bad">{w.error}</Alert> : !w.data?.length ? <Empty>No pending orders.</Empty> : w.data.map((o) => (
        <div key={o.id} style={{ borderTop: '1px solid #f1f5f9', padding: '8px 0' }}>
          <div className="p1-row" style={{ justifyContent: 'space-between' }}><div><b>{o.testName}</b> <Badge>{o.category === 'RADIOLOGY' ? 'Radiology' : 'Lab'}</Badge><div className="p1-mute">{o.patient?.name} · ordered {fmtDateTime(o.orderedAt)}</div></div>
            <Btn onClick={() => (open === o.id ? setOpen(null) : start(o))}>{open === o.id ? 'Close' : 'Enter result'}</Btn></div>
          {open === o.id && (o.category === 'RADIOLOGY' ? (
            <div className="p1-col" style={{ marginTop: 8 }}>
              <label>Findings<textarea value={nar.findings} onChange={(e) => setNar({ ...nar, findings: e.target.value })} /></label>
              <label>Impression<textarea value={nar.impression} onChange={(e) => setNar({ ...nar, impression: e.target.value })} /></label>
              <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><input type="checkbox" checked={nar.critical} onChange={(e) => setNar({ ...nar, critical: e.target.checked })} /> Critical finding (alert doctor)</label>
              <div><Btn kind="primary" onClick={() => save(o)}>Submit</Btn></div>
            </div>
          ) : (
            <div style={{ marginTop: 8 }}>
              <table className="p1-table"><thead><tr><th>Test</th><th>Value</th><th>Unit</th><th>Normal low</th><th>Normal high</th><th>Critical?</th></tr></thead>
                <tbody>{rows.map((r, i) => <tr key={i}><td>{r.name}</td>
                  <td><input value={r.value} onChange={(e) => set(i, { value: e.target.value })} style={{ width: 90 }} /></td>
                  <td><input value={r.unit} onChange={(e) => set(i, { unit: e.target.value })} style={{ width: 80 }} /></td>
                  <td><input type="number" step="any" value={r.refLow} onChange={(e) => set(i, { refLow: e.target.value })} style={{ width: 80 }} /></td>
                  <td><input type="number" step="any" value={r.refHigh} onChange={(e) => set(i, { refHigh: e.target.value })} style={{ width: 80 }} /></td>
                  <td><input type="checkbox" checked={r.critical} onChange={(e) => set(i, { critical: e.target.checked })} /></td></tr>)}</tbody></table>
              <p className="p1-mute">Abnormal values are flagged automatically from the normal range you enter (use your lab’s reference ranges).</p>
              <Btn kind="primary" onClick={() => save(o)}>Submit</Btn>
            </div>
          ))}
        </div>
      ))}
    </Card>
  );
}
