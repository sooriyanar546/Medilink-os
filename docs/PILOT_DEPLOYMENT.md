# MediLink – Phase 1 clinic pilot: deployment guide

## 1. Environment variables (Vercel → Settings → Environment Variables)
| Name | Notes |
|---|---|
| `DATABASE_URL` | Connection string of the **restricted app role** (section 3), not the Neon owner. |
| `AUTH_SECRET` | 32+ random chars (`openssl rand -base64 32`). Also signs consent tokens unless `CONSENT_SIGNING_SECRET` is set. |
| `CLINIC_NAME`, `CLINIC_ADDRESS`, `CLINIC_PHONE`, `CLINIC_REG_NO` | Printed on prescription PDFs. |
| `PUSHER_APP_ID`, `PUSHER_KEY`, `PUSHER_SECRET`, `PUSHER_CLUSTER`, `NEXT_PUBLIC_PUSHER_KEY`, `NEXT_PUBLIC_PUSHER_CLUSTER` | Live queue. Optional – screens fall back to 10–15 s polling. Channels are private and authorised by `/api/pusher/auth`. |
| `DATABASE_SSL` | Leave unset (certificate verification ON). `disable` only for a local test DB. |
| `GROQ_API_KEY` | Not needed for Phase 1. Leave unset. |
| `NEXT_PUBLIC_SHOW_DEMO`, `NEXT_PUBLIC_SHOW_LEGACY_NAV` | Leave unset in production. |

## 2. Database migrations (run once, in order, as the owner role)
`prisma/migrations/001…005` (already applied earlier) → `006_phase1_pilot_schema.sql` → `007_phase1_rls.sql` → `008_public_signup.sql` (the owner role must have BYPASSRLS; migration 008 stops with a clear message if not).
Both new files are idempotent (safe to re-run). Run with `psql "$OWNER_DATABASE_URL" -f <file>`.

## 3. Restricted application role (REQUIRED for row-level security to work)
Neon's default owner role bypasses RLS. Create a role that does not:
```sql
CREATE ROLE medilink_app LOGIN PASSWORD '<long random>' NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO medilink_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO medilink_app;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO medilink_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO medilink_app;
```
Use this role's connection string as `DATABASE_URL`. Verify: `SELECT rolbypassrls FROM pg_roles WHERE rolname='medilink_app';` must be `f`.

## 4. Create the clinic's accounts (no passwords live in the repo)
```
DATABASE_URL=<owner url> PILOT_DOCTOR_NAME="Dr …" PILOT_DOCTOR_EMAIL=… PILOT_DOCTOR_PASSWORD=<12+ chars> \
PILOT_DOCTOR_FEE=300 PILOT_NURSE_EMAIL=… PILOT_NURSE_PASSWORD=… PILOT_CASHIER_EMAIL=… PILOT_CASHIER_PASSWORD=… \
npm run seed:pilot
```
`prisma/seed.js` (demo data) refuses to run unless `ALLOW_DEMO_SEED=yes` and not production.

## 5. Before go-live checklist
- [ ] **Rotate the Neon password** that was in the original repo's history (`check.js`) – assume it is compromised. Consider rewriting git history or making the repo private.
- [ ] Doctor reviews `src/data/drugs.json` (starter list) and `src/data/tests.json` (set `price` per test; 0 = not billed).
- [ ] Doctor sets weekly hours and fee in the app (Schedule tab).
- [ ] Enter lab reference ranges from your lab when keying results (the app flags H/L from the ranges entered).
- [ ] Dry-run one full day with test patients: check-in → vitals → call → prescribe → sign → pay.
- [ ] Add a printed notice / consent text for patients (DPDP Act 2023 / Rules 2025).
- [ ] Decide data-residency stance: Neon (US), Pusher (set cluster `ap2`), Vercel region `bom1`.

## 6. Tests
`npm test` runs unit tests (time zone, dosage parsing, lab flagging). The end-to-end checks used during development
(76 checks incl. row-level-security isolation) are in `tests/e2e/` – see the header of that file to run them against a scratch DB.

## 7. Known limits in Phase 1
No online payment (cashier records cash/UPI/card), no WhatsApp/SMS, no ABDM/FHIR, no teleconsultation video (toggle only),
in-memory rate limiter (per serverless instance), CSP allows inline scripts (Next.js), legacy screens (Admin/Pharmacy/Mission Control) unchanged.
