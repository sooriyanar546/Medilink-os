/**
 * lib/rxPdf.js — builds the prescription PDF (server side, no network).
 * Fonts are bundled in src/assets/fonts (Noto Sans, SIL OFL) so Tamil and Hindi
 * names/advice render correctly on any server.
 */
import PDFDocument from 'pdfkit';
import path from 'path';
import { describeSlots, TIMING_LABEL } from '@/lib/rx';
import { clinicTimeString } from '@/lib/time';

const FONT_DIR = path.join(process.cwd(), 'src', 'assets', 'fonts');
const FONTS = {
  latin: ['NotoSans-Latin-Regular.woff', 'NotoSans-Latin-Bold.woff'],
  tamil: ['NotoSans-Tamil-Regular.woff', 'NotoSans-Tamil-Bold.woff'],
  deva: ['NotoSans-Devanagari-Regular.woff', 'NotoSans-Devanagari-Bold.woff'],
};
const script = (s) => (/[஀-௿]/.test(s) ? 'tamil' : /[ऀ-ॿ]/.test(s) ? 'deva' : 'latin');

function registerFonts(doc) {
  for (const [k, [r, b]] of Object.entries(FONTS)) {
    doc.registerFont(`${k}-r`, path.join(FONT_DIR, r));
    doc.registerFont(`${k}-b`, path.join(FONT_DIR, b));
  }
}
const fmtDate = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: process.env.CLINIC_TZ || 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(d));
const ageOf = (dob) => { const ms = Date.now() - new Date(dob).getTime(); return Math.max(0, Math.floor(ms / 31557600000)); };

export function buildPrescriptionPdf(d) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Prescription ${d.patient.name}`, Author: d.doctor.name } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    registerFonts(doc);

    // helper: write text choosing the right script font; `bold`, `size`, `color`
    const W = doc.page.width - 80;
    const t = (str, o = {}) => {
      const s = String(str ?? '');
      doc.font(`${script(s)}-${o.bold ? 'b' : 'r'}`).fontSize(o.size || 10).fillColor(o.color || '#111111');
      doc.text(s, o.x ?? doc.x, o.y ?? doc.y, { width: o.width ?? W, align: o.align || 'left', lineGap: 2, continued: !!o.continued });
    };
    const rule = (y = doc.y + 4) => { doc.moveTo(40, y).lineTo(40 + W, y).lineWidth(0.7).strokeColor('#BBBBBB').stroke(); doc.y = y + 6; };

    // ── Header ──
    t(d.clinic.name, { bold: true, size: 18, color: '#0B5D4B' });
    const sub = [d.clinic.address, d.clinic.phone && `Ph: ${d.clinic.phone}`, d.clinic.regNo && `Reg. No: ${d.clinic.regNo}`].filter(Boolean).join('   |   ');
    if (sub) t(sub, { size: 9, color: '#555555' });
    rule();

    // ── Doctor / visit ──
    const top = doc.y;
    t(`Dr. ${d.doctor.name.replace(/^Dr\.?\s*/i, '')}`, { bold: true, size: 12, width: W * 0.6 });
    t(`${d.doctor.specialization}${d.doctor.department ? ' · ' + d.doctor.department : ''}`, { size: 9, color: '#555555', width: W * 0.6 });
    const bottomLeft = doc.y;
    t(`Date: ${fmtDate(d.visit.date)}`, { size: 10, x: 40 + W * 0.65, y: top, width: W * 0.35, align: 'right' });
    if (d.visit.token) t(`Token: ${d.visit.token}`, { size: 10, x: 40 + W * 0.65, width: W * 0.35, align: 'right' });
    doc.y = Math.max(bottomLeft, doc.y); doc.x = 40;
    rule();

    // ── Patient ──
    const meta = [`Age/Sex: ${ageOf(d.patient.dob)} y${d.patient.gender ? ' / ' + d.patient.gender[0] + d.patient.gender.slice(1).toLowerCase() : ''}`,
      d.patient.phone && `Ph: ${d.patient.phone}`, d.patient.bloodGroup && `Blood: ${d.patient.bloodGroup}`].filter(Boolean).join('    ');
    t(d.patient.name, { bold: true, size: 12 });
    t(meta, { size: 9, color: '#444444' });
    if (d.patient.allergies?.length) t(`ALLERGIES: ${d.patient.allergies.join(', ')}`, { bold: true, size: 10, color: '#B00020' });
    const v = d.visit.vitals;
    if (v && typeof v === 'object') {
      const bits = [v.bp && `BP ${v.bp}`, v.hr && `Pulse ${v.hr}`, v.temp && `Temp ${v.temp}`, v.spo2 && `SpO2 ${v.spo2}%`, v.weight && `Wt ${v.weight}`].filter(Boolean);
      if (bits.length) t(`Vitals: ${bits.join('   ')}`, { size: 9, color: '#444444' });
    }
    if (d.note.assessment) { doc.moveDown(0.3); t('Diagnosis', { bold: true, size: 10 }); t(d.note.assessment, { size: 10 }); }
    rule();

    // ── Rx table ──
    t('Rx', { bold: true, size: 16, color: '#0B5D4B' });
    const cols = [{ h: '#', w: 22 }, { h: 'Medicine', w: 190 }, { h: 'Dose (M-A-N)', w: 85 }, { h: 'When', w: 90 }, { h: 'Duration', w: W - 22 - 190 - 85 - 90 }];
    let y = doc.y + 2; let x = 40;
    doc.rect(40, y - 2, W, 16).fillColor('#EAF4F1').fill();
    cols.forEach((c) => { t(c.h, { bold: true, size: 9, x, y, width: c.w }); x += c.w; });
    y += 18;
    if (!d.medications.length) { t('No medicines prescribed.', { size: 10, x: 40, y, width: W }); y = doc.y; }
    d.medications.forEach((m, i) => {
      if (y > doc.page.height - 150) { doc.addPage(); y = 50; }
      const slots = describeSlots(m.frequency);
      const dose = slots.length ? slots.map((s) => (s.qty ? `${s.slot[0]}:${s.qty}` : s.slot)).join('  ') : m.frequency;
      const name = [m.drugName, m.strength, m.form && `(${m.form})`].filter(Boolean).join(' ');
      const cells = [String(i + 1), name, `${m.frequency}\n${dose}`, TIMING_LABEL[m.timing] || '', m.durationDays ? `${m.durationDays} days` : 'As directed'];
      let x2 = 40; let rowBottom = y;
      cells.forEach((cell, k) => { t(cell, { size: 9.5, x: x2, y, width: cols[k].w - 4, bold: k === 1 }); rowBottom = Math.max(rowBottom, doc.y); x2 += cols[k].w; });
      if (m.notes) { t(`Note: ${m.notes}`, { size: 8.5, color: '#555555', x: 40 + cols[0].w, y: rowBottom, width: W - cols[0].w }); rowBottom = doc.y; }
      y = rowBottom + 5;
      doc.moveTo(40, y - 2).lineTo(40 + W, y - 2).lineWidth(0.3).strokeColor('#DDDDDD').stroke();
    });
    doc.x = 40; doc.y = y + 4;

    // ── Investigations / advice / follow-up ──
    if (d.tests?.length) { doc.moveDown(0.5); t('Investigations advised', { bold: true, size: 10 }); t(d.tests.join(', '), { size: 10 }); }
    if (d.note.plan) { doc.moveDown(0.5); t('Advice', { bold: true, size: 10 }); t(d.note.plan, { size: 10 }); }
    if (d.note.followUpDate) { doc.moveDown(0.5); t(`Follow-up: ${fmtDate(d.note.followUpDate)}`, { bold: true, size: 10 }); }
    if (d.note.referralDepartment) t(`Referred to: ${d.note.referralDepartment}`, { bold: true, size: 10 });

    // ── Footer ──
    doc.moveDown(2);
    rule();
    t(`Digitally generated and signed by Dr. ${d.doctor.name.replace(/^Dr\.?\s*/i, '')} on ${fmtDate(d.signedAt)}, ${clinicTimeString(new Date(d.signedAt))}. No physical signature required.`, { size: 8, color: '#666666' });
    t('This prescription is valid only for the patient named above. Do not self-medicate; consult your doctor if symptoms persist or worsen.', { size: 8, color: '#666666' });
    doc.end();
  });
}
