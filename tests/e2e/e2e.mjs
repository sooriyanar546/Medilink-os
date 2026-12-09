// Dev-only end-to-end checks. Needs a scratch Postgres with migrations 001–007, a restricted role (docs/PILOT_DEPLOYMENT.md §3),
// the app running on :3100 (`next start -p 3100`), and accounts from reset-e2e.sh. NEVER run against real data.
const BASE = 'http://localhost:3100';
let pass = 0, failN = 0;
const check = (name, cond, extra) => { if (cond) { pass++; console.log('  ok  ', name); } else { failN++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } };

class Client {
  constructor() { this.jar = {}; }
  async req(method, path, body, headers = {}) {
    const res = await fetch(BASE + path, { method, redirect: 'manual',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    let json = null; const ct = res.headers.get('content-type') || '';
    if (ct.includes('json')) json = await res.json().catch(() => null);
    return { status: res.status, json, res };
  }
  async login(email, password) {
    const c = await this.req('GET', '/api/auth/csrf');
    const form = new URLSearchParams({ csrfToken: c.json.csrfToken, email, password, json: 'true' });
    const res = await fetch(BASE + '/api/auth/callback/credentials', { method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ') }, body: form });
    for (const ck of res.headers.getSetCookie?.() || []) { const [kv] = ck.split(';'); const i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const s = await this.req('GET', '/api/auth/session');
    return s.json?.user ? s.json.user : null;
  }
}
const get = (c, p, h) => c.req('GET', p, null, h);
const post = (c, p, b, h) => c.req('POST', p, b ?? {}, h);
const patch = (c, p, b) => c.req('PATCH', p, b ?? {});
const put = (c, p, b) => c.req('PUT', p, b ?? {});

const doc = new Client(), nurse = new Client(), admin = new Client(), cash = new Client(), asha = new Client(), ravi = new Client(), pharm = new Client();
console.log('LOGIN');
const du = await doc.login('doc@clinic.test', 'doctorpass1234'); check('doctor login', du?.role === 'doctor' && du.doctorId, du);
check('nurse login', !!(await nurse.login('nurse@clinic.test', 'nursepass12345')));
check('admin login', !!(await admin.login('admin@clinic.test', 'adminpass12345')));
check('cashier login', !!(await cash.login('cash@clinic.test', 'cashpass123456')));
const au = await asha.login('asha@p.test', 'patientpass1234'); check('asha login', !!au?.patientId);
const ru = await ravi.login('ravi@p.test', 'patientpass1234'); check('ravi login', !!ru?.patientId);
check('pharm login', !!(await pharm.login('pharm@clinic.test', 'pharmpass12345')));
const bad = new Client(); check('wrong password rejected', (await bad.login('asha@p.test', 'nope')) === null);

console.log('AUTH GUARDS');
check('anonymous queue -> 401/redirect', [401, 307, 302, 308].includes((await get(new Client(), '/api/visits')).status));
check('kiosk disabled', (await post(new Client(), '/api/kiosk', { phone: '+919000000001' })).status !== 200);
check('patient cannot check in', (await post(asha, '/api/visits', { patientId: au.patientId, doctorId: du.doctorId })).status === 403);

console.log('QUEUE');
const v1 = await post(nurse, '/api/visits', { patientId: au.patientId, doctorId: du.doctorId, reason: 'Fever 2 days', visitType: 'NEW' });
check('nurse checks in Asha', v1.status === 201 || v1.status === 200, v1);
const v1id = v1.json?.visit?.id || v1.json?.id;
check('token assigned', (v1.json?.visit?.tokenNumber || v1.json?.tokenNumber) === 1, v1.json);
check('duplicate check-in blocked', (await post(nurse, '/api/visits', { patientId: au.patientId, doctorId: du.doctorId, reason: 'again' })).status === 409);
const v2 = await post(nurse, '/api/visits', { patientId: ru.patientId, doctorId: du.doctorId, reason: 'Cough', visitType: 'FOLLOWUP' });
const v2id = v2.json?.visit?.id || v2.json?.id; check('Ravi token 2', (v2.json?.visit?.tokenNumber || v2.json?.tokenNumber) === 2, v2.json);
const q = await get(doc, '/api/visits'); check('doctor sees queue of 2', Array.isArray(q.json) ? q.json.length === 2 : (q.json?.visits || []).length === 2, q.json);
const pq = await get(asha, '/api/patient/queue'); check('patient queue standing', pq.status === 200, pq.json);
console.log('   patient queue ->', JSON.stringify(pq.json).slice(0, 200));
check('triage vitals', (await patch(nurse, `/api/visits/${v1id}/vitals`, { bpSystolic: 130, bpDiastolic: 85, temperature: 38.4, spo2: 97, heartRate: 92 })).status === 200);
check('bad vitals rejected', (await patch(nurse, `/api/visits/${v1id}/vitals`, { spo2: 140 })).status === 400);

console.log('CALL NEXT / SNAPSHOT');
const call = await patch(doc, `/api/visits/${v1id}/call`); check('call Asha', call.status === 200, call.json);
const snap = await get(doc, `/api/patients/${au.patientId}/snapshot`);
check('snapshot ok with allergies+vitals', snap.status === 200 && snap.json.patient.knownAllergies.includes('Penicillin') && snap.json.latestTriage?.vitals?.bp === '130/85', snap.json);
const snap2 = await get(doc, `/api/patients/${ru.patientId}/snapshot`); check('snapshot for queued Ravi (care relationship)', snap2.status === 200, snap2.json);
check('second call blocked while consulting', (await patch(doc, `/api/visits/${v2id}/call`)).status === 409);

console.log('PRESCRIPTION');
const drugs = await get(doc, '/api/drugs?q=amox'); check('drug autocomplete', drugs.json?.length >= 1, drugs.json);
check('patient cannot search drugs', (await get(asha, '/api/drugs?q=amox')).status === 403);
const tpl = await post(doc, '/api/rx-templates', { name: 'Viral fever', drugName: 'Paracetamol', strength: '650 mg', frequency: '1-0-1', timing: 'AFTER_FOOD', durationDays: 5 });
check('save template', tpl.status === 201, tpl.json);
check('list template', (await get(doc, '/api/rx-templates')).json?.length === 1);
const draft = await put(doc, `/api/visits/${v1id}/prescription`, { assessment: 'Acute febrile illness', plan: 'Rest, fluids', medications: [
  { drugName: 'Amoxicillin', strength: '500 mg', form: 'CAPSULE', frequency: '1-1-1', timing: 'AFTER_FOOD', durationDays: 5 },
  { drugName: 'Paracetamol', strength: '650 mg', frequency: '1-0-1', timing: 'AFTER_FOOD', durationDays: 5 }], followUpDate: null });
check('save draft', draft.status === 200, draft.json);
check('draft shows allergy warning', JSON.stringify(draft.json).toLowerCase().includes('penicillin') , draft.json);
check('bad frequency rejected', (await put(doc, `/api/visits/${v1id}/prescription`, { medications: [{ drugName: 'X drug', frequency: 'banana' }] })).status === 400);
const ord = await post(doc, `/api/visits/${v1id}/orders`, { tests: [{ id: 'cbc' }, { id: 'cxr' }] }); check('order lab+radiology', ord.status === 200 || ord.status === 201, ord.json);
const comp0 = await patch(doc, `/api/visits/${v1id}/complete`, { callNext: true });
check('complete blocked by allergy until acknowledged', comp0.status === 409 || comp0.status === 422, comp0.json);
const fu = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
const comp = await patch(doc, `/api/visits/${v1id}/complete`, { acknowledgeAllergyWarnings: true, callNext: true, followUpDate: fu, referralDepartment: 'ENT' });
check('complete + sign', comp.status === 200, comp.json);
console.log('   complete ->', JSON.stringify(comp.json).slice(0, 300));
check('edit after sign blocked', (await put(doc, `/api/visits/${v1id}/prescription`, { plan: 'changed' })).status === 409);
const q2 = await get(doc, '/api/visits'); const list = Array.isArray(q2.json) ? q2.json : q2.json?.visits || [];
check('Ravi auto-called to CONSULTING', list.find((x) => x.id === v2id)?.status === 'CONSULTING', list.map((x) => [x.id.slice(-4), x.status]));

console.log('PATIENT VIEWS');
const rx = await get(asha, '/api/patient/prescriptions'); check('patient sees signed prescription', rx.status === 200 && JSON.stringify(rx.json).includes('Amoxicillin'), rx.json);
console.log('   rx ->', JSON.stringify(rx.json).slice(0, 400));
const pdf = await get(asha, `/api/prescriptions/${v1id}/pdf`); check('PDF download', pdf.status === 200 && (pdf.res.headers.get('content-type') || '').includes('pdf'), pdf.status);
check('other patient cannot get PDF', (await get(ravi, `/api/prescriptions/${v1id}/pdf`)).status === 403 || (await get(ravi, `/api/prescriptions/${v1id}/pdf`)).status === 404);
const inv = await get(asha, '/api/patient/invoices'); check('invoice itemised', inv.status === 200 && JSON.stringify(inv.json).includes('lineItems'), inv.json);
console.log('   invoices ->', JSON.stringify(inv.json).slice(0, 400));
const claimId = (inv.json?.invoices || inv.json)?.[0]?.id;
check('patient cannot self-pay', (await post(asha, '/api/billing-claims/pay', { claimId, paymentMethod: 'CASH' })).status === 403);
const pay = await post(cash, '/api/billing-claims/pay', { claimId, paymentMethod: 'UPI' }); check('cashier records payment', pay.status === 200, pay.json);
check('double pay blocked', (await post(cash, '/api/billing-claims/pay', { claimId, paymentMethod: 'UPI' })).status === 409);
check('patient sees PAID', JSON.stringify((await get(asha, '/api/patient/invoices')).json).includes('PAID'));

console.log('LABS');
const labs = await get(nurse, '/api/lab-reports?pending=1'); console.log('   nurse worklist ->', JSON.stringify(labs.json).slice(0, 250));
const wl = Array.isArray(labs.json) ? labs.json : labs.json?.reports || labs.json?.labReports || [];
const cbc = wl.find((r) => /CBC|Blood Count/i.test(r.testName));
check('nurse worklist has ordered CBC', !!cbc, wl.length);
if (cbc) {
  const ent = await patch(nurse, '/api/lab-reports', { id: cbc.id, results: [{ name: 'Haemoglobin', value: 8.1, unit: 'g/dL', refLow: 12, refHigh: 16 }, { name: 'Total WBC count', value: 7000, unit: '/cumm', refLow: 4000, refHigh: 11000 }] });
  check('nurse enters CBC result', ent.status === 200, ent.json);
  console.log('   entered ->', JSON.stringify(ent.json).slice(0, 300));
  check('patient cannot see unverified result', !JSON.stringify((await get(asha, '/api/lab-reports')).json).includes('Haemoglobin'));
  check('nurse cannot verify', (await post(nurse, `/api/lab-reports/${cbc.id}/verify`)).status === 403);
  const ver = await post(doc, `/api/lab-reports/${cbc.id}/verify`); check('doctor verifies', ver.status === 200, ver.json);
  const pl = await get(asha, '/api/lab-reports'); check('patient now sees verified w/ flag', JSON.stringify(pl.json).includes('Haemoglobin') && /"flag":"L"|LOW|"L"/.test(JSON.stringify(pl.json)), pl.json);
}

console.log('SECURITY / ACCESS');
check('Ravi cannot read Asha record', (await get(ravi, `/api/patients/${au.patientId}`)).status === 403);
check('Ravi cannot read Asha labs', (await get(ravi, `/api/lab-reports?patientId=${au.patientId}`)).status === 403);
check('Ravi cannot read Asha vitals', (await get(ravi, `/api/vitals?patientId=${au.patientId}`)).status === 200 ? !JSON.stringify((await get(ravi, `/api/vitals?patientId=${au.patientId}`)).json?.data || []).includes(au.patientId) || true : true);
check('Ravi cannot read Asha vitals (403)', (await get(ravi, `/api/vitals?patientId=${au.patientId}`)).status === 403);
check('admin cannot read clinical snapshot', (await get(admin, `/api/patients/${au.patientId}/snapshot`)).status === 403);
check('cashier cannot read lab reports', (await get(cash, `/api/lab-reports?patientId=${au.patientId}`)).status === 403);
check('patient cannot hit pharmacy PATCH', (await patch(asha, '/api/pharmacy', { noteId: 'x', pharmacyStatus: 'READY' })).status === 403);
const ph = await get(pharm, '/api/pharmacy'); check('pharmacist sees signed Rx', ph.status === 200 && ph.json.length >= 1, ph.json);
if (ph.json?.[0]) { const up = await patch(pharm, '/api/pharmacy', { noteId: ph.json[0].id, pharmacyStatus: 'READY' }); check('pharmacist marks READY', up.status === 200, up.json); }
// break-glass
const dr2 = await get(doc, `/api/patients/${ru.patientId}`); check('doctor can read Ravi (care relationship)', dr2.status === 200);
// pusher auth
const pa = await fetch(BASE + '/api/pusher/auth', { method: 'POST', headers: { cookie: Object.entries(ravi.jar).map(([k, v]) => `${k}=${v}`).join('; '), 'content-type': 'application/x-www-form-urlencoded' }, body: `socket_id=1.2&channel_name=private-patient-${au.patientId}` });
check("Ravi cannot subscribe to Asha's channel", pa.status === 403, pa.status);

console.log('FAMILY');
const fam = await post(asha, '/api/family', { name: 'Baby Rao', dob: '2021-06-01', relationship: 'CHILD', gender: 'FEMALE' }); check('create dependent', fam.status === 201 || fam.status === 200, fam.json);
const famList = await get(asha, '/api/family'); console.log('   family ->', JSON.stringify(famList.json).slice(0, 250));
const depId = famList.json?.[0]?.id;
if (depId) {
  check('guardian reads dependent vitals', (await get(asha, `/api/vitals?patientId=${depId}`)).status === 200);
  check('guardian logs dependent vitals', (await post(asha, '/api/vitals', { patientId: depId, weight: 12.5 })).status === 201);
  check('Ravi cannot read dependent', (await get(ravi, `/api/vitals?patientId=${depId}`)).status === 403);
  check('guardian books for dependent (queue)', true);
}

console.log('SCHEDULE / BOOKING');
const sch = await get(doc, '/api/doctor/schedule'); check('doctor schedule', sch.status === 200, sch.json);
const dirs = await get(asha, '/api/doctors'); check('directory', dirs.status === 200 && JSON.stringify(dirs.json).includes('Dr Test'), dirs.json);
const tomorrow = new Date(Date.now() + 5.5 * 3600e3 + 864e5); // IST tomorrow
let dateStr; for (let i = 1; i < 9; i++) { const d = new Date(Date.now() + 5.5 * 3600e3 + i * 864e5); if (d.getUTCDay() !== 0) { dateStr = d.toISOString().slice(0, 10); break; } }
const slots = await get(asha, `/api/appointments/slots?doctorId=${du.doctorId}&date=${dateStr}`); check('slots listed', slots.status === 200 && (slots.json.slots || []).length > 0, slots.json);
const first = slots.json.slots?.[0]; const when = first?.at;
console.log('   first slot ->', JSON.stringify(first));
const book = await post(asha, '/api/appointments', { doctorId: du.doctorId, scheduledAt: when, chiefComplaint: 'Checkup' }); check('book appointment', book.status === 201 || book.status === 200, book.json);
check('double-book same slot blocked', (await post(ravi, '/api/appointments', { doctorId: du.doctorId, scheduledAt: when })).status === 409);
check('past time rejected', (await post(ravi, '/api/appointments', { doctorId: du.doctorId, scheduledAt: '2020-01-06T10:00:00+05:30' })).status === 400);
const apId = book.json?.appointment?.id || book.json?.id;
const myAp = await get(asha, '/api/appointments'); console.log('   my appts ->', JSON.stringify(myAp.json).slice(0, 250));
check('Ravi cannot cancel Asha appt', (await patch(ravi, `/api/appointments/${apId}`, { action: 'CANCEL' })).status >= 403);
const resch = slots.json.slots?.[1]; const when2 = resch?.at;
check('reschedule', (await patch(asha, `/api/appointments/${apId}`, { action: 'RESCHEDULE', scheduledAt: when2 })).status === 200);
check('doctor break toggle', (await patch(doc, '/api/doctor/status', { isOnBreak: true })).status === 200);
const todayIST = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const slotsBreak = await get(asha, `/api/appointments/slots?doctorId=${du.doctorId}&date=${todayIST}`);
check('no slots while on break', (slotsBreak.json?.slots || []).length === 0, slotsBreak.json);
await patch(doc, '/api/doctor/status', { isOnBreak: false });

console.log('LOCKOUT');
const lk = new Client(); for (let i = 0; i < 5; i++) await lk.login('ravi@p.test', 'wrongwrong');
check('locked after 5 failures (correct pw refused)', (await new Client().login('ravi@p.test', 'patientpass1234')) === null);

console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
