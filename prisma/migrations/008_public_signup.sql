-- ============================================================
-- Migration 008: public patient sign-up without weakening RLS.
-- Idempotent. Requires 001 and 007 first.
--
-- Problem: /api/auth/signup runs with no logged-in session, so the
-- row-level policies (which need PATIENT, ADMIN or NURSE) refuse the
-- INSERT into "Patient". Sign-up failed with a generic 500.
--
-- Fix: a narrow SECURITY DEFINER function that is the ONLY anonymous
-- path into "Patient". It creates one patient record from validated
-- fields and checks for duplicate phone numbers. Policies stay strict.
--
-- Requirement: the function runs with its OWNER's privileges. Because
-- "Patient" is FORCE ROW LEVEL SECURITY, that owner must have BYPASSRLS
-- (or be a superuser), otherwise the INSERT is refused again. The check
-- below stops the migration if that is not true, so the problem is
-- visible at deploy time rather than at sign-up time.
-- ============================================================

DO $$
DECLARE
  owner_can_bypass boolean;
BEGIN
  SELECT r.rolbypassrls OR r.rolsuper
    INTO owner_can_bypass
    FROM pg_roles r
    JOIN pg_class c ON c.relowner = r.oid
   WHERE c.oid = '"Patient"'::regclass;

  IF NOT COALESCE(owner_can_bypass, false) THEN
    RAISE EXCEPTION 'Migration 008 stopped: the owner of "Patient" lacks BYPASSRLS. Public sign-up would fail under FORCE RLS. Use an owner role with BYPASSRLS (see docs/PILOT_DEPLOYMENT.md).';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public_register_patient(
  p_name        text,
  p_phone       text,
  p_email       text,
  p_dob         timestamp,
  p_blood_group text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  new_id text;
BEGIN
  IF p_name IS NULL OR length(btrim(p_name)) = 0 THEN
    RETURN jsonb_build_object('status', 'invalid_name');
  END IF;

  IF p_phone IS NULL OR length(btrim(p_phone)) = 0 THEN
    RETURN jsonb_build_object('status', 'invalid_phone');
  END IF;

  IF EXISTS (SELECT 1 FROM "Patient" WHERE phone = p_phone) THEN
    RETURN jsonb_build_object('status', 'duplicate_phone');
  END IF;

  new_id := gen_random_uuid()::text;

  INSERT INTO "Patient" ("id", "name", "dob", "phone", "email", "bloodGroup", "createdAt", "updatedAt")
  VALUES (new_id, btrim(p_name), COALESCE(p_dob, timestamp '1990-01-01'), p_phone,
          NULLIF(btrim(p_email), ''), NULLIF(btrim(p_blood_group), ''), now(), now());

  RETURN jsonb_build_object('status', 'created', 'id', new_id);
END;
$$;

-- Only the application role may call it, and only as an anonymous
-- caller would: the function itself is the gate.
REVOKE ALL ON FUNCTION public_register_patient(text, text, text, timestamp, text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medilink_app') THEN
    GRANT EXECUTE ON FUNCTION public_register_patient(text, text, text, timestamp, text) TO medilink_app;
  END IF;
END $$;
