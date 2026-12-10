# New client onboarding checklist (one deployment per client)

Target: about 1 hour of hands-on work, plus the client's own review. Replace `<slug>` with a short client name, e.g. `sunrise-clinic`.

## A. Before you touch anything (paperwork)
- [ ] Service agreement signed (scope, fees, support hours, uptime promise, termination).
- [ ] Data-processing agreement signed: client = data fiduciary, you = processor; breach notice within 72 h; data return/deletion on exit; list of sub-processors (Vercel, Neon, Pusher).
- [ ] Client names one person who can approve changes and one doctor who signs off the drug/test lists.
- [ ] Patient-facing notice/consent text agreed (DPDP).
- [ ] You have professional indemnity cover that includes software used in clinical settings (check with your insurer).

## B. Infrastructure (separate for every client)
- [ ] Neon: new project `<slug>-prod` (region closest to India available). Never reuse another client's project.
- [ ] Run `prisma/migrations/001…008` as the owner role. Keep the owner URL in your password manager only.
- [ ] Create the restricted role `medilink_app` (docs/PILOT_DEPLOYMENT.md §3) and confirm `rolbypassrls = f`.
- [ ] Vercel: new project `<slug>` from the repo; region `bom1`. Do not share env vars between clients.
- [ ] Pusher: new app `<slug>` (cluster `ap2`) — or leave unset to use polling.
- [ ] Generate a fresh `AUTH_SECRET` for this client (`openssl rand -base64 32`).
- [ ] Set env vars (PILOT_DEPLOYMENT.md §1): `DATABASE_URL` = restricted role, `AUTH_SECRET`, `CLINIC_NAME/ADDRESS/PHONE/REG_NO`, Pusher keys.
- [ ] Custom domain (e.g. `<slug>.yourdomain.com`) with HTTPS.

## C. Clinic setup
- [ ] `npm run seed:pilot` with the client's doctor, front-desk and cashier emails and strong passwords (12+ chars). Hand credentials over securely; ask each person to change theirs.
- [ ] Doctor opens Schedule tab: weekly hours, slot length, fee.
- [ ] Doctor reviews `src/data/drugs.json` and `src/data/tests.json` (set test prices; 0 = not billed). Commit a per-client copy or branch if lists differ.
- [ ] Clinic letterhead details check: generate one test prescription PDF and have the doctor read it.

## D. Dry run (must pass before real patients)
- [ ] Register 2 test patients. Book one appointment, check in with QR, check in one walk-in.
- [ ] Front desk takes vitals; doctor calls patient, snapshot opens with allergies and vitals.
- [ ] Doctor writes a prescription with an allergy conflict: signing is blocked until acknowledged.
- [ ] Order a lab test; front desk enters the result; doctor signs off; patient sees it with abnormal values flagged.
- [ ] Cashier records payment; patient sees "Paid".
- [ ] Patient downloads the prescription PDF; the text reads correctly.
- [ ] Log in with a wrong password 5 times: account locks for 15 minutes.
- [ ] Delete the test patients (or mark clearly) before go-live.

## E. Go-live and after
- [ ] Back-up check: Neon point-in-time restore enabled; note the retention period for the client.
- [ ] Uptime monitor on `/api/health` (e.g. free UptimeRobot) alerting you by phone.
- [ ] Error monitoring: Sentry DSN set for this client.
- [ ] Give the client a one-page "who to call" sheet and your support hours.
- [ ] Week-1 check-in call; week-4 review of what slowed their day.

## F. Offboarding (agree this up front)
- [ ] Export all client data to them in an open format (CSV/JSON + PDFs).
- [ ] Delete their Neon project, Vercel project, Pusher app and domain records; confirm in writing.

## Per-client record (keep in your own sheet)
Client · go-live date · Neon project · Vercel project · domain · DPA signed (date) · support hours · monthly fee · next review date.
