// Run: node --test tests/phase1_unit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../src/lib/time.js';
import * as RX from '../src/lib/rx.js';
import * as LAB from '../src/lib/labs.js';

// ── time (IST) ───────────────────────────────────────────────────────────────
test('clinicInstant: 10:00 IST is 04:30 UTC regardless of server zone', () => {
  assert.equal(T.clinicInstant('2026-12-04', '10:00').toISOString(), '2026-12-04T04:30:00.000Z');
});
test('clinicDateString: 23:30 UTC on 3 Dec is already 4 Dec in IST', () => {
  assert.equal(T.clinicDateString(new Date('2026-12-03T23:30:00Z')), '2026-12-04');
  assert.equal(T.clinicDateString(new Date('2026-12-03T18:29:00Z')), '2026-12-03');
});
test('dayOfWeekOf uses the calendar date (2026-12-04 is a Friday)', () => {
  assert.equal(T.dayOfWeekOf('2026-12-04'), 5);
  assert.equal(T.dayOfWeekOf('2026-12-06'), 0);
});
test('clinicDayBounds spans exactly 24h starting at IST midnight', () => {
  const [s, e] = T.clinicDayBounds('2026-12-04');
  assert.equal(s.toISOString(), '2026-12-03T18:30:00.000Z');
  assert.equal(e - s, 86400000);
});
test('date/time validators reject impossible values', () => {
  assert.ok(T.isValidDateStr('2026-02-28'));
  assert.ok(!T.isValidDateStr('2026-02-30'));
  assert.ok(!T.isValidDateStr('04-12-2026'));
  assert.ok(T.isValidTimeStr('09:05'));
  assert.ok(!T.isValidTimeStr('24:00'));
  assert.ok(!T.isValidTimeStr('9:05'));
});
test('addDays crosses month/year boundaries', () => {
  assert.equal(T.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(T.addDays('2026-03-01', -1), '2026-02-28');
});

// ── prescription ─────────────────────────────────────────────────────────────
test('frequency validation', () => {
  for (const ok of ['1-0-1', '0-0-1', '1-1-1', '0.5-0-0.5', '1-0-1-1', 'sos', 'STAT']) assert.ok(RX.isValidFrequency(ok), ok);
  for (const bad of ['0-0-0', '5-0-1', '1-0', 'twice', '', '1-0-1-1-1', '1--1']) assert.ok(!RX.isValidFrequency(bad), bad);
});
test('describeSlots maps 1-0-1 to Morning + Night only', () => {
  assert.deepEqual(RX.describeSlots('1-0-1'), [{ slot: 'Morning', qty: '1' }, { slot: 'Night', qty: '1' }]);
  assert.deepEqual(RX.describeSlots('0-1-0').map((s) => s.slot), ['Afternoon']);
});
test('describeMedication reads naturally', () => {
  assert.equal(
    RX.describeMedication({ frequency: '1-0-1', timing: 'AFTER_FOOD', durationDays: 5 }),
    'Morning (1), Night (1) · After food · for 5 days'
  );
});
test('normalizeMedications keeps legacy keys and rejects bad rows', () => {
  const good = RX.normalizeMedications([{ drugName: 'Paracetamol', strength: '500mg', form: 'Tablet', frequency: '1-0-1', timing: 'AFTER_FOOD', durationDays: 5 }]);
  assert.ok(good.ok);
  assert.equal(good.meds[0].dosage, '500mg');
  assert.equal(good.meds[0].duration, '5 days');
  const bad = RX.normalizeMedications([{ drugName: '', frequency: '9-9-9', durationDays: 0 }]);
  assert.ok(!bad.ok);
  assert.ok(bad.errors.length >= 3);
});
test('allergy check: direct name, class, and no false alarm', () => {
  const meds = [{ drugName: 'Amoxicillin' }, { drugName: 'Paracetamol' }, { drugName: 'Ibuprofen' }];
  assert.equal(RX.checkAllergies(meds, ['Penicillin']).map((w) => w.drugName).join(), 'Amoxicillin');
  assert.equal(RX.checkAllergies(meds, ['NSAIDs']).map((w) => w.drugName).join(), 'Ibuprofen');
  assert.equal(RX.checkAllergies(meds, ['paracetamol']).length, 1);
  assert.equal(RX.checkAllergies([{ drugName: 'Paracetamol' }], ['Penicillin']).length, 0);
  assert.equal(RX.checkAllergies(meds, []).length, 0);
});

// ── labs ─────────────────────────────────────────────────────────────────────
test('flagging is numeric and range-based', () => {
  const v = LAB.validateResults([
    { name: 'Hb', value: '9.1', unit: 'g/dL', refLow: 12, refHigh: 15 },
    { name: 'WBC', value: '15.2', refLow: 4, refHigh: 11 },
    { name: 'Platelets', value: '250', refLow: 150, refHigh: 450 },
    { name: 'Blood group', value: 'O+' },
  ]);
  assert.ok(v.ok);
  const { rows, severity } = LAB.flagResults(v.rows);
  assert.deepEqual(rows.map((r) => r.flag), ['L', 'H', 'N', null]);
  assert.equal(severity, 'HIGH');
});
test('critical flag wins; all-normal is NORMAL; boundary values are normal', () => {
  assert.equal(LAB.flagResults(LAB.validateResults([{ name: 'K', value: '6.9', refLow: 3.5, refHigh: 5.1, critical: true }]).rows).severity, 'CRITICAL');
  assert.equal(LAB.flagResults(LAB.validateResults([{ name: 'Hb', value: '12', refLow: 12, refHigh: 15 }]).rows).severity, 'NORMAL');
  assert.equal(LAB.flagResults(LAB.validateResults([{ name: 'Hb', value: '15', refLow: 12, refHigh: 15 }]).rows).severity, 'NORMAL');
});
test('validation rejects empty, inverted range, missing value', () => {
  assert.ok(!LAB.validateResults([]).ok);
  assert.ok(!LAB.validateResults([{ name: 'X', value: '1', refLow: 10, refHigh: 5 }]).ok);
  assert.ok(!LAB.validateResults([{ name: 'X', value: '' }]).ok);
});
