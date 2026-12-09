#!/bin/bash
# Recreate the e2e database from db_old (006 applied), apply 007, create restricted role grants, seed accounts.
set -e
cd /tmp/claude-0/-home-claude/1df9c2f8-3ad4-556d-a4f7-f24d2614ecf9/scratchpad/patched
PSQL="psql -h /tmp -p 54329 -U postgres -v ON_ERROR_STOP=1"
$PSQL -d postgres -q -c "DROP DATABASE IF EXISTS e2e" -c "CREATE DATABASE e2e TEMPLATE db_old"
$PSQL -d e2e -q -f prisma/migrations/007_phase1_rls.sql
$PSQL -d e2e -q -c "GRANT USAGE ON SCHEMA public TO medilink_app; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO medilink_app; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO medilink_app;"
export DATABASE_URL='postgresql://postgres@/e2e?host=/tmp&port=54329' DATABASE_SSL=disable
PILOT_DOCTOR_NAME="Dr Test" PILOT_DOCTOR_EMAIL=doc@clinic.test PILOT_DOCTOR_PASSWORD=doctorpass1234 PILOT_NURSE_EMAIL=nurse@clinic.test PILOT_NURSE_PASSWORD=nursepass12345 PILOT_ADMIN_EMAIL=admin@clinic.test PILOT_ADMIN_PASSWORD=adminpass12345 PILOT_CASHIER_EMAIL=cash@clinic.test PILOT_CASHIER_PASSWORD=cashpass123456 node prisma/seed-pilot.js | tail -1
cp ../tools/e2e-setup.cjs ./e2e-setup.tmp.cjs; node e2e-setup.tmp.cjs; rm e2e-setup.tmp.cjs
