-- ============================================================
-- Migration 006: Phase 1 pilot-clinic schema
-- Idempotent. Apply with:  psql "$DATABASE_URL" -f 006_phase1_pilot_schema.sql
-- ============================================================

-- ── Enums ───────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "VisitType" AS ENUM ('NEW', 'FOLLOWUP', 'EMERGENCY', 'TELECONSULT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── Patient ─────────────────────────────────────────────────
-- Dependent profiles (children / elderly) may have no phone of their own.
-- Postgres UNIQUE allows multiple NULLs, so the unique index is kept.
ALTER TABLE "Patient" ALTER COLUMN "phone" DROP NOT NULL;
ALTER TABLE "Patient"
  ADD COLUMN IF NOT EXISTS "gender"            TEXT,
  ADD COLUMN IF NOT EXISTS "knownAllergies"    TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "chronicConditions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "insuranceProvider" TEXT,
  ADD COLUMN IF NOT EXISTS "insurancePolicyNo" TEXT;

-- ── Doctor ──────────────────────────────────────────────────
ALTER TABLE "Doctor"
  ADD COLUMN IF NOT EXISTS "teleconsultEnabled" BOOLEAN          NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "consultationFee"    DOUBLE PRECISION NOT NULL DEFAULT 0;

-- ── Visit: type + daily token ───────────────────────────────
ALTER TABLE "Visit"
  ADD COLUMN IF NOT EXISTS "visitType"   "VisitType" NOT NULL DEFAULT 'NEW',
  ADD COLUMN IF NOT EXISTS "tokenNumber" INTEGER,
  ADD COLUMN IF NOT EXISTS "tokenDay"    TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Visit_doctorId_tokenDay_tokenNumber_key"
  ON "Visit"("doctorId", "tokenDay", "tokenNumber");

-- ── ClinicalNote: follow-up + referral ──────────────────────
ALTER TABLE "ClinicalNote"
  ADD COLUMN IF NOT EXISTS "followUpDate"       TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "referralDepartment" TEXT;

-- ── LabReport: ordering + verification ──────────────────────
ALTER TABLE "LabReport"
  ADD COLUMN IF NOT EXISTS "category"   TEXT             NOT NULL DEFAULT 'LAB',
  ADD COLUMN IF NOT EXISTS "isOrdered"  BOOLEAN          NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "orderedBy"  TEXT,
  ADD COLUMN IF NOT EXISTS "orderedAt"  TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "resultedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "resultedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "verifiedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "price"      DOUBLE PRECISION NOT NULL DEFAULT 0;

-- ── BillingClaim: itemised invoice ──────────────────────────
ALTER TABLE "BillingClaim"
  ADD COLUMN IF NOT EXISTS "lineItems"     JSONB,
  ADD COLUMN IF NOT EXISTS "paymentMethod" TEXT,
  ADD COLUMN IF NOT EXISTS "paidAt"        TIMESTAMP(3);

-- ── Appointment: QR check-in + hard double-booking guard ────
ALTER TABLE "Appointment"
  ADD COLUMN IF NOT EXISTS "qrToken"     TEXT,
  ADD COLUMN IF NOT EXISTS "checkedInAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "Appointment_qrToken_key" ON "Appointment"("qrToken");

-- Two ACTIVE appointments can never hold the same doctor + time slot.
-- (Prisma cannot express partial indexes; this lives only in SQL.)
CREATE UNIQUE INDEX IF NOT EXISTS "Appointment_active_slot_uniq"
  ON "Appointment"("doctorId", "scheduledAt")
  WHERE status IN ('PENDING', 'CONFIRMED', 'CHECKED_IN');

-- ── FamilyLink ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "FamilyLink" (
  "id"                 TEXT         NOT NULL,
  "guardianPatientId"  TEXT         NOT NULL,
  "dependentPatientId" TEXT         NOT NULL,
  "relationship"       TEXT         NOT NULL,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FamilyLink_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FamilyLink_guardianPatientId_fkey"
    FOREIGN KEY ("guardianPatientId")  REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FamilyLink_dependentPatientId_fkey"
    FOREIGN KEY ("dependentPatientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "FamilyLink_guardianPatientId_dependentPatientId_key"
  ON "FamilyLink"("guardianPatientId", "dependentPatientId");
CREATE INDEX IF NOT EXISTS "FamilyLink_guardianPatientId_idx"  ON "FamilyLink"("guardianPatientId");
CREATE INDEX IF NOT EXISTS "FamilyLink_dependentPatientId_idx" ON "FamilyLink"("dependentPatientId");

-- ── RxTemplate ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "RxTemplate" (
  "id"           TEXT         NOT NULL,
  "doctorId"     TEXT         NOT NULL,
  "name"         TEXT         NOT NULL,
  "drugName"     TEXT         NOT NULL,
  "strength"     TEXT,
  "form"         TEXT,
  "frequency"    TEXT         NOT NULL,
  "timing"       TEXT         NOT NULL DEFAULT 'AFTER_FOOD',
  "durationDays" INTEGER,
  "notes"        TEXT,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RxTemplate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RxTemplate_doctorId_idx" ON "RxTemplate"("doctorId");

-- ── User: login lockout ─────────────────────────────────────
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lockedUntil"      TIMESTAMP(3);

-- ── A doctor can have only ONE patient in consultation at a time ──
-- Skipped (with a notice) if legacy data already violates it; fix the data and re-run.
DO $$ BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "Visit_one_consulting_per_doctor"
    ON "Visit"("doctorId") WHERE status = 'CONSULTING';
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Visit_one_consulting_per_doctor skipped: several CONSULTING visits exist for one doctor. Resolve them and re-run.';
END $$;
