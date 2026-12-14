# NUTRITION ZEO – Gampola

A working school nutrition reporting app built from the approved navy-blue dashboard design. The interface uses only the supplied government emblem and Gampola zone logo.

## Open the local demonstration

The app prepared on this computer runs at **http://127.0.0.1:3100**. It contains clearly labelled synthetic data for eight demonstration schools.

| Role | Username | Demo password |
|---|---|---|
| Administrator | `admin` | `AdminDemo!2026` |
| Supervision officer | `officer` | `OfficerDemo!2026` |
| Nutrition teacher | `teacher` | `TeacherDemo!2026` |
| Nutrition officer | `nutrition` | `NutritionDemo!2026` |
| Finance officer | `finance` | `FinanceDemo!2026` |

Demo credentials are deliberately public and are shown only when `DEMO_MODE=true`. Never use these accounts or this database for actual school or student records.

To restart on Windows, open a terminal in this folder and run:

```powershell
npm ci
npm run local
```

The local helper requires Node.js 22 or later and PostgreSQL 16 or later. It detects PostgreSQL under `C:\Program Files\PostgreSQL` or accepts `POSTGRES_BIN`. On a fresh copy it creates `.env` with random local secrets and initializes a private cluster in `.local/postgres`, listening only on `127.0.0.1:55432`. It does not change the default PostgreSQL service. If these ports are already occupied, change the local ports in `.env`. Keep the terminal open while using the app. Ctrl+C stops the web app; PostgreSQL can remain available for the next run.

## Implemented features

- Persistent, role-scoped summary: school reporting, girls/boys/student totals, monitoring visits, measurement completion and expenditure. The summary stays visible while the main content scrolls and refreshes with HTMX every 60 seconds.
- A responsive navy dashboard, school/year/month/term filters, reporting coverage, pending submissions and recent activity.
- Annex 03 monitoring visits, with officer identity, a selected reporting month and one JPEG or PNG photo per submitted visit. Officers see their own records, and the photo is included in the PDF.
- Annex 07 girls/boys counts for Grades 1–13 plus a separate special education category. Teachers are limited to their assigned school. A submitted report is locked until an administrator authorizes correction.
- Annex 08 school rosters and term start/end measurements. Completion uses the eligible roster for that checkpoint, not an assumed student count. No clinical diagnosis is calculated.
- Annex 10 expenditure recorded against the month it relates to, with exact two-decimal currency validation.
- Drafts, submitted snapshots, optimistic version checks, repeat-submit prevention, correction requests, administrator reopening, revision records and audit logs. Reopening does not remove the last submitted figures from the summary.
- User creation, school registration, removal of user access, one-time 15-minute password reset links, first-login password change and self-service password changes. Disabling an account retains its reporting history.
- A4 monitoring, nutritional-status and expenditure PDFs, plus an A3 landscape student-number report. Exports contain source fields, totals, repeated headers, page numbers and required signature/stamp spaces. Annex 08 contains an aggregate summary followed by restricted student tables for all available terms of the selected year.

The app stores data in **PostgreSQL**, uses **Drizzle ORM** for application queries and transactions, **Express on Node.js** for routes and sessions, **EJS** for server-rendered HTML, **HTMX**, **CSS** and **JavaScript** for the interface. `pdf-lib` and Fontkit produce the reports. No SQLite, browser storage or in-memory demo substitute is used for reporting records.

## Role decisions used in this implementation

| Role | Entry permissions | Scope |
|---|---|---|
| Administrator | All four annexes | All active schools in the zone |
| Supervision officer | Annex 03 | Own monitoring records across permitted schools |
| Nutrition teacher | Annex 07, Annex 08, Annex 10, suppliers | Assigned school |
| Nutrition officer | Annex 08 | Assigned school |
| Finance officer | Annex 10 | Assigned school |

Teachers use one account for student numbers, BMI measurements, monthly expenditure and suppliers. Enter one supplier record per supplier and reporting month. The supplier form follows the field order in Book1.xlsx. Use Reports & exports to download the latest submitted data from any authorized module as PDF or CSV.

Administrators manage schools under Schools & users. Deleting a school removes it from active reporting and preserves its historical submissions. Adding the same census number restores the school and its existing assignments.

For an existing installation, run `npm run db:setup` before restarting the app to apply the database migrations.

Special education students are counted once, separately from Grades 1–13. Student numbers, suppliers, expenditure and monitoring use a reporting month and year. BMI uses the reporting year, school term and start/end measurement point. Select Archived annual records to view and export older annual student or supplier reports.

## Set up a real environment

1. Provision an empty PostgreSQL database and an application database account. Use a separate database from the demonstration.
2. Run `npm ci` in this directory. Copy `.env.example` to `.env` and supply your `DATABASE_URL` and a random `SESSION_SECRET` of at least 32 characters. Set the correct `APP_URL`; keep `DEMO_MODE=false`.
3. Run `npm run db:setup`. This applies the checked-in, checksummed SQL migrations under `drizzle/` transactionally. The Drizzle table definitions are in `src/db/schema.js`. Future schema changes should include a new reviewed numbered SQL migration; never modify an already-applied migration.
4. Create the initial administrator without putting the password in a command-line argument:

```powershell
$env:ADMIN_PASSWORD = Read-Host 'Initial administrator password'
npm run create:admin -- admin "Zonal Administrator"
Remove-Item Env:ADMIN_PASSWORD
```

5. Run `npm start`. For production, put the app behind HTTPS, use `NODE_ENV=production`, set the trusted `APP_URL`, and set `TRUST_PROXY=1` only when a single trusted reverse proxy is in front of it. Production sessions require HTTPS cookies. Use `DATABASE_SSL=true` when the database requires verified TLS. Set `HOST=0.0.0.0` only where a server/container must accept connections beyond loopback.
6. Add the real school register and school-specific users through **Schools & users**. The administrator delivers temporary passwords and reset links directly to account holders. This app does not send emails or messages.

Database changes, session records, report history and audit logs are all stored in PostgreSQL. Back up that database and establish the programme's student-data retention and authorized-access policy before live use. Keep `.env` and `.local` private. The source ZIP excludes local secrets, installed dependencies and database files.

A Dockerfile is included for a server deployment; an external PostgreSQL database and the above environment variables are still required. Public hosting and a domain are not configured by this local build.

## Tests and checks

```powershell
npm test
```

The normal test command runs domain and PDF checks. Database and full application integration tests are opt-in and should use a disposable demonstration database:

```powershell
$env:RUN_DB_TESTS = 'true'
$env:RUN_APP_TESTS = 'true'
$env:NODE_ENV = 'test'
npm test
```

Integration tests exercise sign-in, every main page, server authorization, CSRF rejection, submission locks, duplicate detection, edit approval, snapshot summaries and all four export endpoints. Database tests roll back their test rows; application tests remove the reports they create. Do not run them against production. Browser checks also verified desktop and 390-pixel phone layouts, menu operation, loaded grade counts and the persistent summary.

## Project map

| Path | Purpose |
|---|---|
| `src/app.js` | Express routes, access control, sessions, CSRF and workflow transactions |
| `src/domain.js` | Validation, period handling, role rules and summary calculations |
| `src/db/` | PostgreSQL connection and Drizzle table definitions |
| `drizzle/` | Reviewed SQL schema migrations |
| `src/pdf.js` | All four annex exports and pagination |
| `views/` | EJS pages, forms and HTMX summary fragment |
| `public/app.css`, `public/app.js` | Responsive interface and small client-side interactions |
| `public/assets/` | The two user-supplied identity images |
| `public/fonts/` | Open Font License Sinhala/Tamil export fonts and their licenses |
| `scripts/` | Local startup, database initialization, demo seeding and admin creation |
| `tests/` | Domain, database, application and PDF tests |

Technical references: [Express documentation](https://expressjs.com/en/guide/migrating-5/), [Drizzle PostgreSQL documentation](https://orm.drizzle.team/docs/get-started-postgresql) and [HTMX documentation](https://htmx.org/docs/). The original reporting requirements are in the supplied Word brief and Annexes 03, 07, 08 and 10 of the supplied school nutrition PDF.

Fonts: [Noto Sans Sinhala](https://github.com/notofonts/noto-fonts/tree/main/hinted/ttf/NotoSansSinhala) and [Noto Sans Tamil](https://github.com/google/fonts/tree/main/ofl/notosanstamil). User-supplied identity marks remain the property of their respective owners.
