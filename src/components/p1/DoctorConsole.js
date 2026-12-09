'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import catalog from '@/data/tests.json';
import { channels, events } from '@/lib/channels';
import { api, useApi, useToast, Card, Btn, Badge, Alert, Empty, Spinner, Tabs, fmtDate, fmtDateTime, minutesSince, ageOf } from './kit';

const FREQS = ['1-0-1', '1-1-1', '1-0-0', '0-0-1', '0-1-0', '1-1-1-1', 'SOS'];
const TIMING = [['AFTER_FOOD', 'After food'], ['BEFORE_FOOD', 'Before food'], ['WITH_FOOD', 'With food'], ['EMPTY_STOMACH', 'Empty stomach'], ['BEDTIME', 'Bedtime'], ['ANYTIME', 'Any time']];
const blankMed = () => ({ drugName: '', strength: '', form: '', frequency: '1-0-1', timing: 'AFTER_FOOD', durationDays: 5, notes: '' });

export default function DoctorConsole() {
  const [tab, setTab] = useState('queue');
  return (
    <div className="p1">
      <Tabs value={tab} onChange={setTab} tabs={[['queue', 'Today’s OPD'], ['schedule', 'Schedule & availability']]} />
      {tab === 'queue' ? <QueueTab /> : <ScheduleTab />}
    </div>
  );
}

/* ───────────────────────── Live queue ───────────────────────── */
function QueueTab() {
  const [toast, toastNode] = useToast();
  const q = useApi('/api/visits?today=1', { pollMs: 15000, realtime: [[channels.queue(), events.QUEUE_UPDATED]] });
  const sched = useApi('/api/doctor/schedule');
  const [busy, setBusy] = useState(false);
  const visits = q.data || [];
  const consulting = visits.find((v) => v.status === 'CONSULTING');
  const waiting = visits.filter((v) => v.status === 'WAITING');
  const [openId, setOpenId] = useState(null);
  const active = consulting || null;

  const act = async (fn) => { setBusy(true); const r = await fn(); setBusy(false); if (!r.ok) toast(r.error, 'bad'); await q.reload(); return r; };
  const callVisit = (id) => act(() => api(`/api/visits/${id}/call`, { method: 'PATCH' }));
  const callNext = () => waiting[0] && callVisit(waiting[0].id);
  const skip = (id, action) => act(() => api(`/api/visits/${id}/skip`, { method: 'PATCH', body: { action } }));
  const toggle = async (patch) => { const r = await api('/api/doctor/status', { method: 'PATCH', body: patch }); r.ok ? sched.reload() : toast(r.error, 'bad'); };
  const d = sched.data?.doctor;

  return (
    <div className="p1-grid2">
      {toastNode}
      <div className="p1-col">
        <Card title={`Queue · ${waiting.length} waiting`} right={<Btn kind="primary" disabled={busy || !!consulting || !waiting.length} onClick={callNext}>Call next</Btn>}>
          {d && (
            <div className="p1-row" style={{ marginBottom: 10 }}>
              <label className="p1-pill"><input type="checkbox" checked={!!d.isOnBreak} onChange={(e) => toggle({ isOnBreak: e.target.checked })} /> On break</label>
              <label className="p1-pill"><input type="checkbox" checked={!!d.teleconsultEnabled} onChange={(e) => toggle({ teleconsultEnabled: e.target.checked })} /> Teleconsult</label>
            </div>
          )}
          {d?.isOnBreak && <Alert kind="warn">You are on break — patients can’t book today’s slots.</Alert>}
          {q.loading && !q.data ? <Spinner /> : q.error ? <Alert kind="bad">{q.error}</Alert> : !visits.length ? <Empty>No patients in the queue.</Empty> : null}
          {consulting && <QItem v={consulting} now />}
          {waiting.map((v) => (
            <QItem key={v.id} v={v} actions={<>
              <Btn onClick={() => callVisit(v.id)} disabled={busy || !!consulting}>Call</Btn>
              <Btn onClick={() => skip(v.id, 'MOVE_BACK')} disabled={busy}>Skip</Btn>
            </>} />
          ))}
        </Card>
      </div>
      <div>
        {active ? <Consult key={active.id} visit={active} onDone={() => q.reload()} toast={toast} onSkip={(a) => skip(active.id, a)} />
          : <Card><Empty>{waiting.length ? 'Press “Call next” to start the next consultation. The patient’s snapshot opens automatically.' : 'Waiting for patients to check in.'}</Empty></Card>}
      </div>
    </div>
  );
}

function QItem({ v, now, actions }) {
  const critical = v.isCritical || v.visitType === 'EMERGENCY';
  return (
    <div className={`p1-qitem ${now ? 'now' : ''}`}>
      <div className="p1-token">{v.tokenNumber ?? '–'}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 700 }}>{v.patient?.name}</div>
        <div className="p1-row" style={{ gap: 6 }}>
          <Badge kind={v.visitType === 'FOLLOWUP' ? 'info' : critical ? 'bad' : ''}>{v.visitType === 'FOLLOWUP' ? 'Follow-up' : critical ? 'Emergency' : 'New'}</Badge>
          {v.vitals && <Badge kind="ok">Vitals done</Badge>}
          {now ? <Badge kind="ok">In consultation</Badge> : <span className="p1-mute">waiting {minutesSince(v.checkInAt)} min</span>}
        </div>
        {v.reason && <div className="p1-mute" style={{ marginTop: 2 }}>{v.reason}</div>}
      </div>
      {actions}
    </div>
  );
}

/* ───────────────────────── Consultation ───────────────────────── */
function Consult({ visit, onDone, toast, onSkip }) {
  const pid = visit.patient.id;
  const snap = useApi(`/api/patients/${pid}/snapshot`);
  const [meds, setMeds] = useState([blankMed()]);
  const [note, setNote] = useState({ assessment: '', plan: '', followUpDate: '', referralDepartment: '' });
  const [warnings, setWarnings] = useState([]);
  const [ack, setAck] = useState(false);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);

  // restore any saved draft (e.g. after a page refresh)
  useEffect(() => { (async () => {
    const r = await api(`/api/visits/${visit.id}/prescription`);
    const n = r.ok ? r.data.note : null;
    if (n) {
      if (Array.isArray(n.medications) && n.medications.length) setMeds(n.medications.map((m) => ({ ...blankMed(), ...m, strength: m.strength || m.dosage || '' })));
      setNote({ assessment: n.assessment || '', plan: n.plan || '', followUpDate: n.followUpDate ? n.followUpDate.slice(0, 10) : '', referralDepartment: n.referralDepartment || '' });
    }
    if (r.ok) setWarnings(r.data.allergyWarnings || []);
    loaded.current = true;
  })(); }, [visit.id]);

  // auto-save draft shortly after the last edit
  const payload = useMemo(() => ({
    medications: meds.filter((m) => m.drugName.trim()).map((m) => ({ ...m, durationDays: m.durationDays === '' ? null : Number(m.durationDays) })),
    assessment: note.assessment, plan: note.plan, followUpDate: note.followUpDate || null, referralDepartment: note.referralDepartment,
  }), [meds, note]);
  const saveDraft = useCallback(async (p) => {
    const r = await api(`/api/visits/${visit.id}/prescription`, { method: 'PUT', body: p });
    if (r.ok) { setWarnings(r.data.allergyWarnings || []); setSaved('Draft saved'); return true; }
    setSaved(''); toast(r.error, 'bad'); return false;
  }, [visit.id, toast]);
  useEffect(() => { if (!loaded.current) return; setSaved('Saving…'); const t = setTimeout(() => saveDraft(payload), 1200); return () => clearTimeout(t); }, [payload, saveDraft]);

  const complete = async () => {
    setBusy(true);
    if (!(await saveDraft(payload))) { setBusy(false); return; }
    const r = await api(`/api/visits/${visit.id}/complete`, { method: 'PATCH', body: { acknowledgeAllergyWarnings: ack, callNext: true } });
    setBusy(false);
    if (r.ok) { toast('Prescription signed and sent to the patient'); onDone(); return; }
    if (r.data?.allergyWarnings) setWarnings(r.data.allergyWarnings);
    toast(r.error, 'bad');
  };

  const s = snap.data;
  return (
    <div className="p1-col">
      <Card title={`${visit.patient.name}${ageOf(visit.patient.dob) != null ? ` · ${ageOf(visit.patient.dob)}y` : ''}${visit.patient.gender ? ` · ${visit.patient.gender[0]}` : ''}`}
        right={<div className="p1-row"><Btn onClick={() => onSkip('MOVE_BACK')}>Patient not here</Btn></div>}>
        {visit.reason && <div style={{ marginBottom: 8 }}><b>Complaint:</b> {visit.reason}</div>}
        {snap.loading && !s ? <Spinner /> : snap.error ? <Alert kind="bad">{snap.error}</Alert> : s && <Snapshot s={s} />}
      </Card>

      <Card title="Prescription" right={<span className="p1-mute">{saved}</span>}>
        <label>Diagnosis / assessment<textarea value={note.assessment} onChange={(e) => setNote({ ...note, assessment: e.target.value })} /></label>
        <Medicines meds={meds} setMeds={setMeds} warnings={warnings} toast={toast} />
        <label style={{ marginTop: 10 }}>Advice for the patient<textarea value={note.plan} onChange={(e) => setNote({ ...note, plan: e.target.value })} placeholder="Rest, fluids, diet, warning signs…" /></label>
      </Card>

      <Orders visit={visit} toast={toast} />

      <Card title="Follow-up & referral">
        <div className="p1-row">
          <label>Follow-up on<input type="date" value={note.followUpDate} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setNote({ ...note, followUpDate: e.target.value })} /></label>
          {[7, 14, 30].map((n) => <Btn key={n} onClick={() => setNote({ ...note, followUpDate: new Date(Date.now() + n * 864e5).toISOString().slice(0, 10) })}>+{n}d</Btn>)}
          <label>Refer to department<input value={note.referralDepartment} onChange={(e) => setNote({ ...note, referralDepartment: e.target.value })} placeholder="e.g. ENT" /></label>
        </div>
      </Card>

      {warnings.length > 0 && (
        <Alert kind="bad">
          <b>Allergy warning</b>
          <ul style={{ margin: '6px 0 8px 18px' }}>{warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul>
          <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, color: 'inherit' }}><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I have reviewed this and still want to prescribe</label>
        </Alert>
      )}
      <div className="p1-row" style={{ justifyContent: 'flex-end' }}>
        <Btn kind="primary" big disabled={busy || (warnings.length > 0 && !ack)} onClick={complete}>{busy ? 'Signing…' : 'Sign, send & call next'}</Btn>
      </div>
    </div>
  );
}

function Snapshot({ s }) {
  const t = s.latestTriage?.vitals;
  return (
    <div className="p1-col">
      <div className="p1-row">
        {s.patient.knownAllergies?.length ? s.patient.knownAllergies.map((a) => <Badge key={a} kind="bad">⚠ Allergy: {a}</Badge>) : <Badge kind="ok">No known allergies recorded</Badge>}
        {s.patient.chronicConditions?.map((c) => <Badge key={c} kind="warn">{c}</Badge>)}
        {s.patient.bloodGroup && <Badge>{s.patient.bloodGroup}</Badge>}
      </div>
      {t ? (
        <div className="p1-row">
          {t.bp && <span className="p1-pill">BP <b>{t.bp}</b></span>}
          {t.temperature != null && <span className="p1-pill">Temp <b>{t.temperature}°C</b></span>}
          {t.spo2 != null && <span className="p1-pill">SpO₂ <b className={t.spo2 < 94 ? 'p1-abn' : ''}>{t.spo2}%</b></span>}
          {t.heartRate != null && <span className="p1-pill">HR <b>{t.heartRate}</b></span>}
          {t.weight != null && <span className="p1-pill">Wt <b>{t.weight} kg</b></span>}
          <span className="p1-mute">triage {fmtDateTime(s.latestTriage.checkInAt)}</span>
        </div>
      ) : <span className="p1-mute">No triage vitals yet.</span>}
      <details>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Past visits & prescriptions ({s.past?.length || 0})</summary>
        {!s.past?.length ? <Empty>No previous signed visits.</Empty> : s.past.map((v) => (
          <div key={v.id} style={{ borderTop: '1px solid #f1f5f9', padding: '8px 0' }}>
            <b>{fmtDate(v.checkInAt)}</b> · {v.doctor?.name} — {v.clinicalNote?.assessment || v.reason || 'No diagnosis recorded'}
            <div className="p1-mute">{(v.clinicalNote?.medications || []).map((m) => `${m.drugName} ${m.strength || m.dosage || ''} ${m.frequency}`).join(' · ')}</div>
          </div>
        ))}
      </details>
      <details>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Lab & radiology results ({s.labs?.length || 0})</summary>
        {!s.labs?.length ? <Empty>No results on file.</Empty> : s.labs.map((l) => (
          <div key={l.id} className="p1-row" style={{ padding: '4px 0' }}>
            <span>{l.testName}</span>
            <Badge kind={l.severity === 'CRITICAL' ? 'bad' : l.severity === 'NORMAL' ? 'ok' : 'warn'}>{l.severity}</Badge>
            {!l.verifiedAt && <Badge kind="info">awaiting your sign-off</Badge>}
            <span className="p1-mute">{fmtDate(l.createdAt)}</span>
          </div>
        ))}
      </details>
    </div>
  );
}

/* ── medicines: autocomplete, templates ── */
function Medicines({ meds, setMeds, warnings, toast }) {
  const tpl = useApi('/api/rx-templates');
  const flagged = new Set((warnings || []).map((w) => w.drugName));
  const set = (i, patch) => setMeds((m) => m.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const addTpl = (id) => {
    const t = (tpl.data || []).find((x) => x.id === id); if (!t) return;
    const row = { drugName: t.drugName, strength: t.strength || '', form: t.form || '', frequency: t.frequency, timing: t.timing, durationDays: t.durationDays ?? '', notes: t.notes || '' };
    setMeds((m) => (m.length === 1 && !m[0].drugName ? [row] : [...m, row]));
  };
  const saveTpl = async (m) => {
    const name = window.prompt('Template name (e.g. “Viral fever – adult”)'); if (!name) return;
    const r = await api('/api/rx-templates', { method: 'POST', body: { name, ...m } });
    r.ok ? (toast('Template saved'), tpl.reload()) : toast(r.error, 'bad');
  };
  return (
    <div className="p1-col" style={{ marginTop: 10 }}>
      <div className="p1-row">
        <b>Medicines</b>
        <select value="" onChange={(e) => addTpl(e.target.value)} aria-label="Insert a saved template">
          <option value="">+ Saved template…</option>
          {(tpl.data || []).map((t) => <option key={t.id} value={t.id}>{t.name} — {t.drugName} {t.frequency}</option>)}
        </select>
        {tpl.data?.length > 0 && <span className="p1-mute">templates are private to you</span>}
      </div>
      {meds.map((m, i) => (
        <div key={i} className="p1-card" style={{ background: flagged.has(m.drugName) ? '#fef2f2' : '#f8fafc', borderColor: flagged.has(m.drugName) ? '#fecaca' : undefined }}>
          <div className="p1-row" style={{ alignItems: 'flex-end' }}>
            <DrugInput value={m.drugName} onPick={(d, s) => set(i, { drugName: d.name, form: d.form, strength: s || d.strengths[0] || '' , _strengths: d.strengths })} onText={(t) => set(i, { drugName: t })} />
            <label>Strength<input list={`str-${i}`} value={m.strength} onChange={(e) => set(i, { strength: e.target.value })} style={{ width: 120 }} /></label>
            <datalist id={`str-${i}`}>{(m._strengths || []).map((s) => <option key={s} value={s} />)}</datalist>
            <label>Dose (M-A-N)<input value={m.frequency} onChange={(e) => set(i, { frequency: e.target.value.toUpperCase() })} style={{ width: 90 }} /></label>
            <label>When<select value={m.timing} onChange={(e) => set(i, { timing: e.target.value })}>{TIMING.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Days<input type="number" min="1" max="365" value={m.durationDays} onChange={(e) => set(i, { durationDays: e.target.value })} style={{ width: 70 }} /></label>
            <Btn kind="danger" onClick={() => setMeds((x) => (x.length > 1 ? x.filter((_, j) => j !== i) : [blankMed()]))} aria-label="Remove medicine">✕</Btn>
          </div>
          <div className="p1-row" style={{ marginTop: 6 }}>
            {FREQS.map((f) => <button key={f} type="button" className="p1-pill" onClick={() => set(i, { frequency: f })} style={{ cursor: 'pointer' }}>{f}</button>)}
            <input placeholder="Note (e.g. avoid driving)" value={m.notes} onChange={(e) => set(i, { notes: e.target.value })} style={{ flex: 1, minWidth: 160 }} />
            {m.drugName && <Btn onClick={() => saveTpl(m)}>Save as template</Btn>}
          </div>
        </div>
      ))}
      <div><Btn onClick={() => setMeds((m) => [...m, blankMed()])}>+ Add medicine</Btn></div>
    </div>
  );
}

function DrugInput({ value, onPick, onText }) {
  const [hits, setHits] = useState([]); const [open, setOpen] = useState(false);
  const timer = useRef(null);
  const onChange = (e) => {
    const t = e.target.value; onText(t); setOpen(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => { const r = await api(`/api/drugs?q=${encodeURIComponent(t)}`); setHits(r.ok ? r.data : []); }, 200);
  };
  return (
    <label style={{ position: 'relative', flex: 1, minWidth: 200 }}>Medicine
      <input value={value} onChange={onChange} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Type 2+ letters…" autoComplete="off" />
      {open && hits.length > 0 && (
        <div className="p1-sug">{hits.map((d) => <button key={d.id} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onPick(d); setOpen(false); }}>
          <b>{d.name}</b> <span className="p1-mute">{d.form.toLowerCase()} · {d.strengths.join(', ')}</span></button>)}</div>
      )}
    </label>
  );
}

/* ── lab & radiology ordering ── */
function Orders({ visit, toast }) {
  const ord = useApi(`/api/visits/${visit.id}/orders`, { pollMs: 20000 });
  const [pick, setPick] = useState('');
  const tests = catalog.tests;
  const groups = [...new Set(tests.map((t) => t.group))];
  const add = async () => {
    if (!pick) return;
    const r = await api(`/api/visits/${visit.id}/orders`, { method: 'POST', body: { tests: [{ id: pick }] } });
    r.ok ? (setPick(''), ord.reload()) : toast(r.error, 'bad');
  };
  const del = async (id) => { const r = await api(`/api/visits/${visit.id}/orders?labReportId=${id}`, { method: 'DELETE' }); r.ok ? ord.reload() : toast(r.error, 'bad'); };
  const verify = async (id) => { const r = await api(`/api/lab-reports/${id}/verify`, { method: 'POST' }); r.ok ? (toast('Result signed off — visible to patient'), ord.reload()) : toast(r.error, 'bad'); };
  return (
    <Card title="Lab & radiology orders">
      <div className="p1-row">
        <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Choose a test">
          <option value="">Choose a test…</option>
          {groups.map((g) => <optgroup key={g} label={g}>{tests.filter((t) => t.group === g).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>)}
        </select>
        <Btn onClick={add} disabled={!pick}>Order</Btn>
      </div>
      {(ord.data || []).map((o) => (
        <div key={o.id} style={{ borderTop: '1px solid #f1f5f9', marginTop: 8, paddingTop: 8 }}>
          <div className="p1-row" style={{ justifyContent: 'space-between' }}>
            <div><b>{o.testName}</b> <Badge>{o.category === 'RADIOLOGY' ? 'Radiology' : 'Lab'}</Badge>{' '}
              {o.isOrdered ? <Badge kind="warn">Ordered — awaiting result</Badge> : o.verifiedAt ? <Badge kind="ok">Verified</Badge> : <Badge kind="info">Result in — needs your sign-off</Badge>}</div>
            <div className="p1-row">
              {!o.isOrdered && !o.verifiedAt && <Btn kind="primary" onClick={() => verify(o.id)}>Sign off</Btn>}
              {o.isOrdered && <Btn kind="danger" onClick={() => del(o.id)}>Cancel</Btn>}
            </div>
          </div>
          {!o.isOrdered && <ResultView raw={o.rawData} />}
        </div>
      ))}
    </Card>
  );
}

export function ResultView({ raw }) {
  if (!raw) return null;
  if (raw.type === 'NARRATIVE') return <div style={{ marginTop: 6 }}><div><b>Findings:</b> {raw.findings}</div><div><b>Impression:</b> {raw.impression}</div></div>;
  if (raw.type !== 'RESULTS') return null;
  return (
    <table className="p1-table" style={{ marginTop: 6 }}>
      <thead><tr><th>Test</th><th>Result</th><th>Normal range</th><th></th></tr></thead>
      <tbody>{raw.results.map((r, i) => {
        const abn = r.flag === 'H' || r.flag === 'L' || r.critical;
        return <tr key={i}><td>{r.name}</td><td className={abn ? 'p1-abn' : ''}>{r.value} {r.unit}</td><td className="p1-mute">{r.refLow != null || r.refHigh != null ? `${r.refLow ?? '–'} – ${r.refHigh ?? '–'}` : '—'}</td>
          <td>{abn && <Badge kind="bad">{r.critical ? 'CRITICAL' : r.flag === 'H' ? 'High' : 'Low'}</Badge>}</td></tr>;
      })}</tbody>
    </table>
  );
}

/* ───────────────────────── Schedule ───────────────────────── */
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function ScheduleTab() {
  const [toast, toastNode] = useToast();
  const s = useApi('/api/doctor/schedule');
  const [week, setWeek] = useState(null); const [fee, setFee] = useState('');
  useEffect(() => { if (s.data) { setWeek(s.data.week.map((d) => ({ ...d }))); setFee(s.data.doctor.consultationFee ?? ''); } }, [s.data]);
  if (s.loading && !week) return <Spinner />;
  if (s.error) return <Alert kind="bad">{s.error}</Alert>;
  if (!week) return null;
  const set = (i, patch) => setWeek((w) => w.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const save = async () => {
    const r = await api('/api/doctor/schedule', { method: 'PUT', body: { days: week.map((d) => ({ dayOfWeek: d.dayOfWeek, isActive: !!d.isActive, startTime: d.startTime, endTime: d.endTime, slotDurationMinutes: d.slotDurationMinutes })) } });
    if (!r.ok) return toast(r.error, 'bad');
    const f = await api('/api/doctor/status', { method: 'PATCH', body: { consultationFee: Number(fee) } });
    if (!f.ok) return toast(f.error, 'bad');
    toast(r.data.orphanedAppointments?.length ? `Saved. ${r.data.orphanedAppointments.length} existing booking(s) now fall outside your hours — please contact those patients.` : 'Schedule saved');
    s.reload();
  };
  return (
    <div className="p1-col" style={{ maxWidth: 760 }}>
      {toastNode}
      <Card title="Weekly hours">
        {week.map((d, i) => (
          <div key={d.dayOfWeek} className="p1-row" style={{ padding: '6px 0', borderBottom: '1px solid #f1f5f9' }}>
            <label style={{ flexDirection: 'row', alignItems: 'center', width: 130, gap: 8 }}><input type="checkbox" checked={!!d.isActive} onChange={(e) => set(i, { isActive: e.target.checked })} />{DAYS[d.dayOfWeek]}</label>
            {d.isActive ? <>
              <input type="time" value={d.startTime} onChange={(e) => set(i, { startTime: e.target.value })} aria-label="Opens" />
              <span>to</span>
              <input type="time" value={d.endTime} onChange={(e) => set(i, { endTime: e.target.value })} aria-label="Closes" />
              <select value={d.slotDurationMinutes} onChange={(e) => set(i, { slotDurationMinutes: Number(e.target.value) })} aria-label="Slot length">{[10, 15, 20, 30, 45, 60].map((m) => <option key={m} value={m}>{m} min slots</option>)}</select>
            </> : <span className="p1-mute">Closed</span>}
          </div>
        ))}
        <div className="p1-row" style={{ marginTop: 12 }}>
          <label>Consultation fee (₹)<input type="number" min="0" value={fee} onChange={(e) => setFee(e.target.value)} style={{ width: 120 }} /></label>
          <Btn kind="primary" onClick={save}>Save schedule</Btn>
        </div>
        <p className="p1-mute">Times are clinic time (IST). Use “On break” and “Teleconsult” on the OPD tab for same-day changes.</p>
      </Card>
    </div>
  );
}
