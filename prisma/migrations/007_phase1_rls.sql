-- ============================================================
-- Migration 007: RLS policies needed by the Phase 1 features.
-- Idempotent. Requires 001_rls_policies.sql (helper functions) first.
--
-- IMPORTANT: Row-level security only protects you if the application
-- connects as a role WITHOUT the BYPASSRLS attribute and that is not a
-- superuser. Neon's default owner role (neon_superuser member) usually
-- bypasses RLS. Create a restricted application role (see
-- docs/PILOT_DEPLOYMENT.md) and use ITS connection string in production.
-- ============================================================

-- Guardians can read the dependent profiles they created
DROP POLICY IF EXISTS guardian_select_dependents ON "Patient";
CREATE POLICY guardian_select_dependents ON "Patient"
  FOR SELECT USING (
    current_medilink_role() = 'PATIENT'
    AND EXISTS (
      SELECT 1 FROM "FamilyLink" fl
      WHERE fl."guardianPatientId" = current_medilink_patient_id()
        AND fl."dependentPatientId" = "Patient".id
    )
  );

-- Patients (as guardians) can create dependent profiles; front-desk staff can register patients
DROP POLICY IF EXISTS patient_insert_dependent ON "Patient";
CREATE POLICY patient_insert_dependent ON "Patient"
  FOR INSERT WITH CHECK (current_medilink_role() = 'PATIENT');

DROP POLICY IF EXISTS staff_insert_patient ON "Patient";
CREATE POLICY staff_insert_patient ON "Patient"
  FOR INSERT WITH CHECK (current_medilink_role() IN ('ADMIN', 'NURSE'));

-- Nurses (lab desk) can see and complete ordered tests
DROP POLICY IF EXISTS nurse_select_lab ON "LabReport";
CREATE POLICY nurse_select_lab ON "LabReport"
  FOR SELECT USING (current_medilink_role() = 'NURSE');

DROP POLICY IF EXISTS nurse_update_lab ON "LabReport";
CREATE POLICY nurse_update_lab ON "LabReport"
  FOR UPDATE USING (current_medilink_role() = 'NURSE')
  WITH CHECK (current_medilink_role() = 'NURSE');

-- Doctors create/update the invoice for their own completed visits
DROP POLICY IF EXISTS doctor_billing_own_visits ON "BillingClaim";
CREATE POLICY doctor_billing_own_visits ON "BillingClaim"
  FOR ALL USING (
    current_medilink_role() = 'DOCTOR'
    AND EXISTS (
      SELECT 1 FROM "Visit" v
      WHERE v.id = "BillingClaim"."visitId"
        AND v."doctorId" = current_medilink_doctor_id()
    )
  ) WITH CHECK (
    current_medilink_role() = 'DOCTOR'
    AND EXISTS (
      SELECT 1 FROM "Visit" v
      WHERE v.id = "BillingClaim"."visitId"
        AND v."doctorId" = current_medilink_doctor_id()
    )
  );

-- Staff read access to messages (needed because INSERT ... RETURNING applies SELECT policies)
DROP POLICY IF EXISTS staff_select_messages ON "Message";
CREATE POLICY staff_select_messages ON "Message"
  FOR SELECT USING (
    current_medilink_role() IN ('ADMIN', 'NURSE')
    OR (
      current_medilink_role() = 'DOCTOR'
      AND EXISTS (SELECT 1 FROM "Visit" v
                  WHERE v."patientId" = "Message"."patientId"
                    AND v."doctorId" = current_medilink_doctor_id())
    )
  );

-- Doctors may record allergies / chronic conditions for patients they treat.
-- (The API restricts the writable columns; RLS cannot do column-level checks.)
DROP POLICY IF EXISTS doctor_update_medical_info ON "Patient";
CREATE POLICY doctor_update_medical_info ON "Patient"
  FOR UPDATE USING (
    current_medilink_role() = 'DOCTOR'
    AND EXISTS (SELECT 1 FROM "Visit" v
                WHERE v."patientId" = "Patient".id
                  AND v."doctorId" = current_medilink_doctor_id())
  );

-- Cashier / pharmacist: need the visit row to show patient + doctor on a bill / dispensing slip.
-- NOTE: these policies must NOT reference BillingClaim / ClinicalNote — those tables' own policies
-- reference "Visit", which would make Postgres report "infinite recursion detected in policy".
-- The API only ever selects non-clinical columns for these roles.
DROP POLICY IF EXISTS cashier_select_billed_visits ON "Visit";
CREATE POLICY cashier_select_billed_visits ON "Visit"
  FOR SELECT USING (current_medilink_role() = 'CASHIER');

DROP POLICY IF EXISTS pharmacist_select_rx_visits ON "Visit";
CREATE POLICY pharmacist_select_rx_visits ON "Visit"
  FOR SELECT USING (current_medilink_role() = 'PHARMACIST');

DROP POLICY IF EXISTS pharmacist_update_note_status ON "ClinicalNote";
CREATE POLICY pharmacist_update_note_status ON "ClinicalNote"
  FOR UPDATE USING (current_medilink_role() = 'PHARMACIST' AND status = 'SIGNED')
  WITH CHECK (current_medilink_role() = 'PHARMACIST' AND status = 'SIGNED');

-- RLS cannot restrict columns, so enforce "pharmacist changes pharmacyStatus only" with a trigger.
CREATE OR REPLACE FUNCTION medilink_pharmacist_note_guard() RETURNS trigger AS $$
BEGIN
  IF current_medilink_role() = 'PHARMACIST'
     AND (to_jsonb(NEW) - 'pharmacyStatus') IS DISTINCT FROM (to_jsonb(OLD) - 'pharmacyStatus') THEN
    RAISE EXCEPTION 'Pharmacists may only update pharmacyStatus';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS pharmacist_note_guard ON "ClinicalNote";
CREATE TRIGGER pharmacist_note_guard BEFORE UPDATE ON "ClinicalNote"
  FOR EACH ROW EXECUTE FUNCTION medilink_pharmacist_note_guard();
