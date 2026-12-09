// Creates the pilot clinic's accounts from environment variables. No passwords live in the repo.
//
//   PILOT_DOCTOR_NAME, PILOT_DOCTOR_EMAIL, PILOT_DOCTOR_PASSWORD, PILOT_DOCTOR_SPECIALIZATION (opt), PILOT_DOCTOR_FEE (opt, INR)
//   PILOT_NURSE_EMAIL, PILOT_NURSE_PASSWORD         (front desk / triage)
//   PILOT_ADMIN_EMAIL, PILOT_ADMIN_PASSWORD         (clinic owner/admin; optional)
//   PILOT_CASHIER_EMAIL, PILOT_CASHIER_PASSWORD     (optional)
//   DATABASE_URL
// Re-running is safe: existing users are updated (password reset), not duplicated.
const { Pool } = require('pg');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: '.env.local' });

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`Missing ${k}`); process.exit(1); } return v; };
const strong = (pw, k) => { if (pw.length < 12) { console.error(`${k} must be at least 12 characters`); process.exit(1); } return pw; };

const pool = new Pool({
  connectionString: need('DATABASE_URL'),
  ssl: process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: true },
});
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function upsertUser(email, name, role, password, extra = {}) {
  const hash = await bcrypt.hash(password, 12);
  return prisma.user.upsert({
    where: { email },
    update: { password: hash, name, role, failedLoginCount: 0, lockedUntil: null, ...extra },
    create: { email, name, role, password: hash, ...extra },
  });
}

async function main() {
  const name = need('PILOT_DOCTOR_NAME');
  const email = need('PILOT_DOCTOR_EMAIL');
  const pw = strong(need('PILOT_DOCTOR_PASSWORD'), 'PILOT_DOCTOR_PASSWORD');
  const existing = await prisma.user.findUnique({ where: { email }, select: { doctorId: true } });
  const fee = Number(process.env.PILOT_DOCTOR_FEE || 300);
  const docData = {
    name, specialization: process.env.PILOT_DOCTOR_SPECIALIZATION || 'General Medicine',
    department: process.env.PILOT_DOCTOR_SPECIALIZATION || 'General Medicine', consultationFee: fee,
  };
  const doctor = existing?.doctorId
    ? await prisma.doctor.update({ where: { id: existing.doctorId }, data: docData })
    : await prisma.doctor.create({ data: docData });
  await upsertUser(email, name, 'DOCTOR', pw, { doctorId: doctor.id });

  // Default schedule Mon–Sat 10:00–13:00 & can be edited by the doctor in the app.
  for (const dayOfWeek of [1, 2, 3, 4, 5, 6]) {
    await prisma.doctorSchedule.upsert({
      where: { doctorId_dayOfWeek: { doctorId: doctor.id, dayOfWeek } },
      update: {},
      create: { doctorId: doctor.id, dayOfWeek, startTime: '10:00', endTime: '13:00', slotDurationMinutes: 15 },
    });
  }

  for (const [prefix, role, label] of [['NURSE', 'NURSE', 'Front Desk'], ['ADMIN', 'ADMIN', 'Clinic Admin'], ['CASHIER', 'CASHIER', 'Cashier']]) {
    const e = process.env[`PILOT_${prefix}_EMAIL`];
    if (!e) continue;
    await upsertUser(e, label, role, strong(need(`PILOT_${prefix}_PASSWORD`), `PILOT_${prefix}_PASSWORD`));
  }
  console.log('Pilot accounts ready.');
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
