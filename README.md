# Hausmeister Pro

Field-service management for Hausmeister and building-cleaning companies:
job sites, monthly work plans, GPS-verified time tracking, photo/voice
documentation, PDF reports and payroll preparation.

- **Web app** (`src/`): Next.js 15, PostgreSQL via `postgres` (Postgres.js)
- **Worker app** (`mobile/`): Expo / React Native — see `mobile/README.md`

## Getting started

```bash
npm ci
cp .env.example .env        # fill in DB_* and JWT_SECRET
npm run db:migrate          # create or update the schema
node scripts/create-admin.mjs
npm run dev                 # http://localhost:9002
```

Production: `npm run build && npm start` (runs `server.js`, which loads `.env.production` or `.env`).

## Database

`db/migrations/` is the single source of truth for the schema.
`npm run db:migrate` applies every migration not yet recorded in
`public.schema_migrations`, each in its own transaction
(`npm run db:migrate -- --status` lists them without changing anything).

- `0001_baseline` consolidates the historical `deploy/*.sql` and
  `supabase/migrations/*` files. It is idempotent, so it is safe on an
  existing production database. Those older folders are kept for reference only.
- `0002_row_level_security` makes PostgreSQL enforce tenant isolation.

Never edit a migration that has been applied; add a new one.

### Tenant isolation

Every company's data is separated twice:

1. **In the API:** every query is filtered by `session.companyId`
   (`src/app/api/*`).
2. **In PostgreSQL:** tenant-scoped routes run inside `withTenant(companyId, tx => …)`
   from `src/lib/db.ts`. It sets `app.company_id` for the transaction, and the
   row-level security policies hide and protect every row of other companies,
   even if a query forgets its `WHERE company_id = …`.

Use `withTenant` for any new query that touches company data. RLS does not
apply to superusers or `BYPASSRLS` roles, so the app must connect as a normal
application role (see `deploy/fix_database_permissions.sql`).

Since migration 0018 the policies **fail closed**: a query on the ordinary pool
without `withTenant` sees no company rows and cannot write any. Work that
legitimately spans companies (login by email, token lookup, cron jobs, payment
webhooks, the platform console) uses `systemSql`, a separate pool whose
connections carry `app.system=on`. Use it only where no single company is known.

### Operating securely

* **Database role:** the app must connect as a role without `SUPERUSER` and
  `BYPASSRLS`; otherwise row-level security does nothing. The app logs a loud
  error at start if it detects such a role.
* **Reverse proxy:** run behind nginx (or similar) with HTTPS, set
  `proxy_set_header X-Real-IP $remote_addr;`, and start the app with
  `HOST=127.0.0.1` so it is reachable only through the proxy. Rate limits
  (login, password reset, sign-up, demo) use that IP; the first
  `X-Forwarded-For` entry is client-controlled and ignored.
* **Login:** 5 failed attempts per IP and address in 10 minutes, 20 per address
  and hour (from anywhere), 50 per IP; unknown addresses take the same time as
  known ones.
* **Headers:** every response carries `X-Frame-Options`, a
  `frame-ancestors 'none'` CSP, `nosniff`, `Referrer-Policy`, and in production
  HSTS. Writing API requests from foreign browser origins are rejected (CSRF);
  request bodies are capped at `MAX_REQUEST_BYTES` (25 MB).
* **Approved working times** can only be changed or deleted by roles that may
  approve them (`time_entries.approve`).

### Company data: export and deletion

* **Export:** administrators download everything of their company as a ZIP
  (JSON + Excel CSV per table, all photos and voice notes) under
  Einstellungen → Datenexport (`/api/company-export`); the platform operator can
  do the same per company. It works without a running subscription.
* **Deletion after the contract ends:** `DATA_RETENTION_DAYS` (default 90) after
  the trial or subscription ended, the daily run in `/api/cron/notifications`
  deletes all company data (`src/lib/data-lifecycle.ts`); administrators get a
  notice 30 and 7 days before. Kept are only the company as our customer and
  our invoices, payments and subscription (§ 147 AO). Paying again stops the
  deletion; the operator can suspend it or delete right away.

## New companies

With `ALLOW_SIGNUP=true`, `/register` lets a company create its own account:
company + first ADMIN, signed in right away, then the settings page guides
through setup (profile, headquarters, job sites, team, first plan).
Off by default. Link your terms and privacy policy with `TERMS_URL` and
`PRIVACY_URL`. Without sign-up, create companies and admins with
`scripts/create-admin.mjs`.

Each company sets its own headquarters and remote-site rule
(Einstellungen → Standort & Fahrzeiten); all travel times are computed on
the server from these.

## Winterdienst

Web: **Winterdienst** (managers, leaders) — today's status per site, the
season log per site, corrections, Streuprotokoll as PDF, and per-site setup
(areas, notes). Worker app: **Winter** tab — pick a site, choose the activity
and grit, take a photo; time and GPS are captured on save. Without signal the
entry is stored on the phone and sent later (up to 72 h).

The log (`winter_service_logs`) is evidence for liability cases:
append-only (a database trigger blocks UPDATE/DELETE), every entry is
SHA-256-chained to the previous one of the same company, and
`GET /api/winter/verify` recomputes the chain. Mistakes are fixed by
correction entries with a reason; the original stays. Weather at the time
of work comes from the German Weather Service (DWD) via Bright Sky.

### Automatic Winterdienst tasks

Winterdienst is switched on per site in the Objekte dialog (or on the
Winterdienst page → *Objekte einrichten*). On frost or snow days each such
site gets a task "Winterdienst" in the Tourplan:

- *Einsätze planen* on the Winterdienst page: preview the DWD forecast per
  site and create the tasks (or force them regardless of the weather).
- Automatically: add to the server's crontab (needs `CRON_SECRET`):

  ```
  0 17 * * *  curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/winter-plan
  30 3 * * *  curl -fsS -H "Authorization: Bearer $CRON_SECRET" "https://<host>/api/cron/winter-plan?day=today"
  ```

Threshold (default: minimum ≤ 1 °C or snow) and on/off are per company.
Workers are taken from the site's previous Winterdienst task; without
them the task stays a draft for the office. Recording the work in the app
marks the task as done.

## Abonnement (Mollie)

Prices net + 19 % VAT: **monthly** 45 € incl. 4 employees + 6 €/additional,
**yearly** 810 € incl. 10 employees + 60 €/additional (two months free).
"Employees" = every account except admins and portal logins that is employed
today. 14-day trial for new sign-ups; all companies that existed before
migration 0014 are exempt (own company).

- Admin → Abonnement: choose plan and package size → Mollie checkout (SEPA,
  card, PayPal …). The first payment creates the mandate; the Mollie
  subscription starts at the end of the first period and renews automatically.
- Package larger: immediately, prorated charge via the mandate. Smaller: from
  the next period. Creating more employees than the package allows is blocked.
- Payment failed: 7 days grace, then **read only** (data visible/exportable,
  no new entries; worker app keeps entries on the phone until paid). Trial over
  or subscription ended: read only.
- Invoices (§ 14 UStG, GoBD): gapless numbers per year (RE-2026-00001),
  immutable snapshot of seller and buyer, PDF in the browser.

Mollie dashboard: enable payment methods that create a mandate for the first
payment – credit card, PayPal, Pay by Bank (iDEAL/Bancontact/EPS for foreign
customers; these produce SEPA direct-debit mandates once SEPA Direct Debit is
enabled). Plain SEPA Direct Debit cannot be used for the first payment.
Package upgrades are charged without checkout on the customer's valid mandate.

Setup: migration `0014_billing.sql`; `MOLLIE_API_KEY`; `NEXT_PUBLIC_APP_URL`
(https – Mollie calls `/api/billing/webhook`); `SELLER_*` (address, USt-IdNr.
or Steuernummer, register). Prices via `BILLING_*` (see `.env.example`).

## E-Mail

Own mailbox via SMTP (IONOS, Strato, Google Workspace, …). Set `SMTP_HOST`,
`SMTP_PORT`, `SMTP_SECURE` (true for 465), `SMTP_USER`, `SMTP_PASS`,
`MAIL_FROM` and `NEXT_PUBLIC_APP_URL` (the public https address – every link
in an email points there, never to the request's Host header). Then
Einstellungen → E-Mail-Versand → „Testmail an mich senden“.

- **Einladung** (Team, Excel-Import, Portal-Zugänge): the person sets their own
  password via a link (7 days, single use). Team → ✉ also sends a new link to
  someone who forgot their password.
- **Passwort vergessen** (login page and worker app): link valid 60 minutes,
  single use; afterwards all devices are signed out. The answer never reveals
  whether an address exists; limited per address and IP.
- **Bestätigung** of the address after self-service sign-up; a banner offers a
  new link until it is confirmed. Existing accounts count as confirmed.
- Only the SHA-256 of a link is stored (`auth_tokens`, migration 0012).
- Without SMTP, sending is off; in development mails are printed to the log.

## Benachrichtigungen

Bell in the web header and in the worker app (Heute → 🔔), plus push
notifications on the phone in the app's language.

| Event | Who |
| --- | --- |
| New published assignment, date moved, removed from team / deleted | assigned workers (not the planner) |
| Winterdienst task planned automatically with a team | that team |
| Defect report from the Kundenportal | ADMIN, MANAGER |
| Still clocked in after 10 h (`NOTIFY_OPEN_SHIFT_HOURS`) | team leader, or the worker on solo tasks; office gets a summary |

Setup:

- Migration `0010_notifications.sql`; then `node scripts/fix-db-permissions.mjs`
  if the app runs with a separate database role.
- Crontab (needs `CRON_SECRET`): reminders + retry of failed pushes

  ```
  0-59/5 * * * *  curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/notifications
  ```

- Push goes through the Expo push service. Android needs Firebase Cloud
  Messaging: create a Firebase project, put `google-services.json` into
  `mobile/` with `"android": { "googleServicesFile": "./google-services.json" }`
  in `app.json`, and upload the FCM V1 service-account key with
  `eas credentials` (Android → Push notifications). Optional:
  `EXPO_ACCESS_TOKEN` if "enhanced push security" is on; `PUSH_DISABLED=1`
  turns sending off (bell still works).

## Lohnabrechnung: amtliche Rechenwerte je Jahr

* **Lohnsteuer** rechnet der amtliche Programmablaufplan (PAP) des BMF, so wie
  er als XML-Pseudocode erscheint. `src/lib/payroll/pap/interpreter.ts` führt
  die Datei aus, ohne Code auszuführen: jeder Ausdruck wird geparst und gegen
  eine feste Liste erlaubter BigDecimal-Operationen geprüft. Geprüft wird
  centgenau gegen 207 Antworten der BMF-Schnittstelle (2026) und 6.000
  Zufallsfälle gegen eine unabhängige Umsetzung (2025/2026).
* **Mitgeliefert:** `src/lib/payroll/pap/xml/Lohnsteuer<Jahr>.xml`, gebündelt
  mit `npm run pap:bundle`.
* **Neue Fassung ohne Deployment:** Der Cron `/api/cron/notifications` sucht
  zweimal täglich beim BMF nach dem PAP des laufenden Jahres und ab Oktober des
  Folgejahres. Eine neue Fassung wird übersetzt, mit Plausibilitätsfällen
  gerechnet und gegen den BMF-Steuerrechner gegengeprüft. Stimmt sie, gilt sie
  sofort; sonst wartet sie auf Freigabe. Die Betreiber (`PLATFORM_ADMIN_EMAILS`)
  bekommen eine Mail. Auf der Seite „Plattform“ lässt sich eine Datei auch
  hochladen oder sofort abrufen. Abschalten: `PAP_AUTO_FETCH=false`.
* **Sozialversicherung, Mindestlohn, Minijob:** `src/lib/payroll/params.ts`.
  Werte, die beim Eintragen noch nicht verkündet waren, stehen in
  `provisional`. Mit ihnen lassen sich Entwürfe rechnen; abschließen lässt sich
  erst, wenn der Betreiber sie auf der Plattform-Seite bestätigt hat. Die
  Bestätigung gilt nur für genau diese Werte.
* **Nachweis:** Jede Abrechnung speichert, welche PAP-Fassung (Stand, SHA-256)
  gerechnet hat. Ein Entwurf, der mit einer inzwischen ersetzten Fassung
  gerechnet wurde, muss vor dem Abschluss neu berechnet werden.

## Stundenprüfung (Lohnabrechnung)

Abrechnungen halten die Stunden vom Tag der Abrechnung fest. Die Stundenprüfung
(`src/lib/payroll/hours-check.ts`) rechnet Archiv und abgeschlossene Monate mit
Arbeitszeitkonto aus der heutigen Zeiterfassung neu und zeigt Abweichungen mit
Grund. „Ins Arbeitszeitkonto buchen“ legt eine Korrekturbuchung an; was erledigt
ist, steht je Zeitraum in `hours_check_items` (Migration 0025), damit nichts
doppelt gebucht wird. Abgeschlossene Abrechnungen bleiben unverändert.

## Dauerplan (recurring visits)

*Dauerplan* (admin, manager, team leader) turns a rule – site, weekdays, every
1/2/4 weeks, team, services – into ordinary rows in `job_assignments`, 14 days
ahead (`src/lib/visit-plans.ts`, dates and public holidays in
`src/lib/visit-plan-dates.ts`). The existing notifications cron job tops the
visits up at most once an hour; no additional scheduled task is needed.

- `visit_plan_days` records every date a plan has handled, so a visit that was
  deleted or moved by hand is never created again.
- Changing, pausing or ending a plan only touches future visits that nobody has
  edited or started.
- A service marked *einmal im Monat* goes on the first visit of the month.
  Services are only planned in the months entered at the site.
- On a public holiday of the plan's federal state nothing is created; the office
  decides: move, plan anyway or cancel.

## Leistungsnachweis

Each company has its own service catalog (Einstellungen → *Leistungskatalog*,
stored in `companies.service_catalog`, served by `/api/services`): names,
groups, colors, order and visibility. Web and worker app both read it from the
server, so changes need no app update. Codes never change; a company starts with
the standard list in `src/lib/services.ts`.

Each site's services (Objekte → *Leistungen & Monate*)
become the checklist of every visit planned in the Einsatzplanung.

- Worker app: *Zeiterfassung* → active shift → **Checkliste**. Per service:
  before photo, ✓ done (an after photo also marks it done), or ✗ not possible
  with a reason. Each tap is saved immediately (`/api/checks`).
- Web: **Leistungsnachweis** — per site and month: planned vs. done, who and
  when, before/after photos, compliance rate ("4 von 6 Leistungen erbracht"),
  and a PDF with a photo appendix for the property manager
  (`/api/reports/leistungsnachweis`).

## Photos and voice notes

Media is stored as files, not in the database. `STORAGE_DRIVER` picks where:

- `local` (default): the app server's disk, under `STORAGE_LOCAL_DIR` (default `./storage`). Include that folder in your backups.
- `s3`: any S3-compatible bucket (Hetzner Object Storage, MinIO, AWS). Set `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and, for most non-AWS providers, `S3_FORCE_PATH_STYLE=true`. Keep the bucket private; the app hands out 5-minute signed links.

Clients still send photos and voice notes as data URLs to `/api/data`. The
API checks the bytes (only JPEG/PNG/WebP/GIF images and common audio
formats, max 15 MB), stores the file, and saves `/api/media/<id>` in
`work_log_entries.content`. Older app versions keep working unchanged.
`GET /api/media/<id>` serves a file only to its own company (workers: only
their own uploads).

Existing Base64 media can be moved with `npm run media:migrate`
(`-- --dry-run` to count first). It is resumable and skips entries it cannot validate.

## Tests

```bash
npm run test:unit           # no database needed
npm run test:integration    # needs PostgreSQL 16
npm test                    # both
```

The integration tests create a throwaway database (`hausmeister_test`), apply
the real migrations and run the app's API route handlers against it as a
non-superuser role. Connection settings (defaults in parentheses):
`TEST_DB_HOST` (`localhost`), `TEST_DB_PORT` (`5432`), `TEST_DB_USER`
(`postgres`), `TEST_DB_PASSWORD` (`postgres`).

They cover tenant isolation (every role of company A against every table of
company B, for every read and write action), row-level security, and
authorization inside a company (workers, admins, payroll, user provisioning).

CI (`.github/workflows/ci.yml`) runs typecheck, lint, all tests and the
production build on every pull request.
