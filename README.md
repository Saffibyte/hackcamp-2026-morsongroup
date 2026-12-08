# hackcamp-2026-group13-bcs

## Morson Praxis Communications Dashboard

A full-screen 16:9 TV dashboard that rotates through five department views every 30 seconds, with a live BBC Business news ticker along the bottom. Signed-in staff can update the figures in a browser admin page; the data is stored in a SQLite database and mirrored to a JSON file.

- **TV view:** `http://localhost:3000/` (public, no sign-in)
- **Admin editor:** `http://localhost:3000/admin` (sign-in required)

Built with Node.js + Express and plain HTML, CSS and JavaScript. There's no framework, no build step and no native add-on: the database uses Node's built-in `node:sqlite` and passwords use Node's built-in `crypto.scrypt`, so `npm install` never needs a C++ compiler (Windows included).

---

## Setup and run

You need **Node.js 22.13 or newer** (Node 24 or 26 recommended). It includes `npm`, `fetch`, the test runner and `node:sqlite`.

```bash
npm install && npm start
```

Open http://localhost:3000 and press **F11** to go full screen on the TV. To use a different port, set `PORT` (for example `PORT=8080 npm start`).

On first start the server creates `data/morson.db` and fills it from `data/dashboard.json`. It also creates the three demo accounts below.

| Environment variable | Purpose |
|---|---|
| `AUTH_SECRET` | Secret used to sign session cookies. **Set this in production** (a long random string). If it is not set, a random secret is generated at start-up, so everyone is signed out whenever the server restarts. |
| `DEMO_PASSWORD` | Optional: when the demo accounts are first created, give all three this password instead of the defaults below. |
| `DB_FILE` | Optional: path to the SQLite file (default `data/morson.db`). |
| `NEWS_URL` | Optional: a different RSS/Atom feed or HTML page for the ticker. |

## Sign-in and roles

`/admin` shows a Morson Praxis sign-in screen first. There are three roles. Each role can do everything the one before it can:

| Role | What it can do |
|---|---|
| **Employee** | Sign in and view the editor in **read-only** mode: every field is disabled, and **Save** is disabled with a "Read-only Employee access" notice. The server refuses its saves (`403`). |
| **Admin** | Edit and save the dashboard data. Each save is recorded in the audit log. |
| **CEO** | Everything an Admin can do, plus the **CEO Panel** tab: the audit log, and user management (add users, change roles). A CEO cannot change their own role. |

### Demo accounts (for testing only)

These accounts are created **only when the `users` table is empty**, which means on first start:

| Username | Password | Role |
|---|---|---|
| `employee` | `Employee#2026` | Employee |
| `admin` | `Admin#2026` | Admin |
| `ceo` | `Ceo#2026` | CEO |

Change these before using the dashboard anywhere real. Either set `DEMO_PASSWORD` before the first start, or sign in as `ceo`, create real accounts and demote or retire the demo ones. To start from scratch, stop the server and delete `data/morson.db`.

### API permissions

| Endpoint | Access |
|---|---|
| `GET /api/dashboard`, `GET /api/news`, `/`, `/admin` | Public |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | Public (`me` returns `401` when signed out) |
| `PUT /api/dashboard` | Admin or CEO (`401` signed out, `403` Employee) |
| `GET /api/audit`, `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id` | CEO only (`403` for Admin and Employee) |

### Security notes

- **Passwords** are hashed with `scrypt` and a random 16-byte salt per user, and checked with `crypto.timingSafeEqual`. Plain-text passwords are never stored or logged, and none are shipped in `public/`.
- **Sessions** use an `HttpOnly`, `SameSite=Lax` cookie (`mp_session`) signed with HMAC-SHA256 using `AUTH_SECRET`. A session lasts 8 hours. Each request reloads the user from the database, so a role change takes effect straight away.
- **Writes** (`PUT`, `POST`, `PATCH`) from another origin are refused with `403`, on top of the `SameSite` cookie.
- **Failed sign-ins:** after 5 failures for one username from one IP address, sign-in is blocked for 15 minutes (`429`). An unknown username takes as long to reject as a wrong password.
- **HTTPS:** the cookie gets the `Secure` flag when the request arrives over HTTPS. Behind a reverse proxy, enable Express `trust proxy` so the server can tell.

## Tests

```bash
npm test
```

This runs `tests/dashboard.test.js` with Node's built-in `node:test` and `node:assert`. The tests cover:

- JSON validation (strict rules on `PUT`) and normalisation (safe defaults on `GET`)
- monthly and cumulative YTD calculations, the M-key month cycle, and currency formatting
- news headline parsing and fallback when the source is offline, returns an HTTP error or has no parseable headlines
- the 2026 data: UK bank holidays, paydays on working days, and no stale 2023/2024 dates in the text
- BBC RSS parsing (`<item>`, `CDATA`, entities, ignoring the channel title), Atom feeds and the HTML fallback parser
- `scrypt` password hashing, signed session tokens and the role hierarchy
- the HTTP API end to end, each test against its own temporary SQLite file:
  - sign-in and sign-out
  - `401`, `403` and `200` responses for each role
  - saves to SQLite and `data/dashboard.json`, the audit log, user management and self-demotion protection
  - data persisting after an app restart
  - static pages, logos and the legal notice

---

## Demo controls (TV view)

| Key | Action |
|---|---|
| `→` / `←` | Next / previous department (restarts the 30 s countdown) |
| `Space` | Pause / resume rotation (a **PAUSED** badge shows in the header) |
| `M` | Cycle the period: **Cumulative (YTD)** → January → … → December → Cumulative |

The active pill in the 5-dot indicator fills up over 30 seconds as the countdown. Each time the loop returns to the first department, the page fetches `/api/dashboard` again, so saved edits show up without refreshing the page.

You can also start the TV view in a particular state by adding these to the URL, which is handy for demos. For example, `/?slide=3&month=6&paused=1` opens IT & Systems for June, paused.

| Parameter | Effect |
|---|---|
| `slide=1`–`5` | Start on that department |
| `month=1`–`12` | Start on that month instead of the cumulative view |
| `paused=1` | Start paused |

## Department views

1. **Business Development** shows bids (monthly and YTD), live bids, value of live bids (£) and current leads. It has two 12-month charts:
   - **Bids per month:** a bar chart.
   - **Value of live bids:** a line and area chart, with a callout on the selected month (for example £3.21m in December).
   - In a month view, both charts dim the months after the selected one.
2. **Health & Safety** shows accidents (monthly and YTD), absences (monthly and YTD) and the H&S bulletin.
3. **IT & Systems** shows scheduled outage days (monthly and YTD), plus:
   - **Status Overview:** bars showing the split between Online and Offline systems (for example 5 Online / 4 Offline) and between successful and failing builds.
   - **System Status:** split into **Offline · Attention needed** on the left (highlighted) and **Online** on the right.
   - **Software Builds:** split into **Build fail** and **Successful**, each with its version and status note.
4. **HR** shows the HR bulletin, upcoming bank holidays (from the selected month onwards) and benefits announcements.
5. **Commercial & Accounts** shows payday for the selected month, payroll bulletins and the best-performing projects.

---

## Updating the data

The live data is stored in the SQLite database `data/morson.db`, in the table `dashboard_state`. `data/dashboard.json` is kept as a readable copy that you can edit by hand.

| Table | Contents |
|---|---|
| `dashboard_state` | One row holding the dashboard JSON. It is filled from `data/dashboard.json` on first run. |
| `users` | `id`, `username`, `password_hash` (scrypt), `role` (`employee`, `admin` or `ceo`), `created_at` |
| `audit_log` | `id`, `username`, `role`, `action` (`dashboard.save`, `dashboard.import`, `user.create` or `user.role`), `summary`, `created_at` |

`GET /api/dashboard` reads from SQLite and returns the same normalised JSON as before. A successful `PUT /api/dashboard` writes to SQLite **and** rewrites `data/dashboard.json`.

You can update the data in two ways:

- **In the browser:** sign in at `/admin` as an Admin or the CEO.
  - The **Quick edit** tab covers monthly figures, bulletins and system or build statuses.
  - The **Full JSON** tab lets you edit everything else.
  - Saving validates the data on the server. If anything is wrong, the page lists each error and **nothing is written**.
- **Directly:** edit `data/dashboard.json` in any text editor.
  - The server sees that the file is newer than its last sync and imports it into SQLite. The audit log records this as `dashboard.import`.
  - The TV view picks up the change on its next loop.
  - If the file is not valid JSON, the server ignores it and keeps serving the last good data from the database.
  - If a field is missing or malformed, `GET /api/dashboard` uses a safe default rather than failing.

The file has these sections:

| Section | Contents |
|---|---|
| `meta` | `year` and `currentMonth` (1–12: the month where the YTD view ends), and `rotationSeconds` (default 30) |
| `businessDevelopment.monthly[]` | `{ month, bids, liveBids, liveBidsValue, currentLeads }` × 12 |
| `healthSafety.monthly[]` | `{ month, accidents, absences, bulletin }` × 12 |
| `healthSafety.bulletin` | `{ title, body }`: optional standing bulletin |
| `itSystems.monthly[]` | `{ month, scheduledOutageDays }` × 12 |
| `itSystems.systems[]` | `{ name, status, note }`, where status is `"Online"` or `"Offline"`; note is optional, e.g. `"unpatched"` |
| `itSystems.builds[]` | `{ name, status, version, note }`, where status is `"Successful build"` or `"Build fail"`; version and note are optional, e.g. `"V2.4"`, `"see logs"` |
| `hr.monthly[]` | `{ month, bulletin, benefits }` × 12 |
| `hr` | `bulletin` (optional standing bulletin), `bankHolidays[]` (`{ date: "YYYY-MM-DD", name }`), `benefits[]` (optional standing `{ title, detail }` items) |
| `commercial.monthly[]` | `{ month, payrollBulletin, bestProjects: ["Project 1", …] }` × 12 |
| `commercial` | `paydays[]` (`{ month, date }`), `payrollBulletins[]` (optional standing `{ title, detail }`), `bestProjects[]` (optional `{ name, client, value, margin }` details; value and margin may be left out) |

The figures, system and build names, and project names come from Morson's official `Hackcamp Data.xlsx` workbook. The dates have been moved to **2026**:

- **Bank holidays:** the 2026 England and Wales dates, each named "Bank Holiday".
- **Paydays:** the 28th, or the working day before it. December is the early 22nd.
- **Expense and timesheet deadlines:** the 21st, or the working day before it. December is the 15th.
- **Annual leave text:** "carried over into 2027".

- **Per-month text:** a monthly bulletin, benefit, payroll note or project list shows only when its month is selected (press `M` to step through the months). The cumulative view shows December's.
- **"None" in the spreadsheet:** leave the field blank (`""`). The server also treats the literal text `"None"` as blank.
- **Standing items:** the top-level `bulletin`, `benefits`, `payrollBulletins` and `bestProjects` are optional. A standing bulletin appears only in months that have no monthly bulletin. Standing benefits and payroll items are added to every month. If a monthly best project has the same name as one in `bestProjects`, its client, £ value and margin are shown next to it.

YTD figures are never stored. They are calculated as the sum of months 1 to the selected month, in `public/metrics.js` (the same code the tests use).

## News ticker

`GET /api/news` fetches the BBC Business RSS feed (`https://feeds.bbci.co.uk/news/business/rss.xml`) on the server, which avoids browser CORS problems.

- **Parsing:** each `<item>` gives its `<title>` and `<link>`. `CDATA` and HTML entities are handled, and the channel's own `<title>` is never shown as a headline. Atom feeds (`<entry>`) also work. If `NEWS_URL` points at an HTML page instead, the server falls back to reading its headings and headline links.

- **Fallback:** if the site is offline, slow (over 5 s), returns an error or gives fewer than 3 usable headlines, the API serves `data/news-fallback.json` instead.
  - You can edit that file freely.
  - The response's `source` field (`live` or `fallback`) tells you which was used.
- **Caching:** results are cached for 5 minutes.
- **Different source:** set `NEWS_URL` to use another feed or page.

## Logos

The official Morson Praxis wordmarks are in `public/assets/`:

- `morson-praxis-white.svg` is the reversed version used in the TV header and the admin page.
- `morson-praxis-logo.svg` is the full-colour version.

- `morson-group-logo.svg` is a **placeholder** Morson Group logo: a red "m" roundel and the "morson" wordmark. It appears on the sign-in card ("A Morson Group company").
- `morson-group-white.svg` is a **placeholder** for the reversed secondary Morson logo: the red roundel and a white "morson" wordmark, with the 45° cut on the final "n". It sits on the dark background at the right-hand end of the TV ticker, next to the © notice.
- `morson-roundel.svg` is a **placeholder** roundel: a Morson Red circle with a white "m" and the 45° cut. It is the browser-tab icon for the TV and admin pages.

Where each logo appears:

| Page | Header (dark) | Footer |
|---|---|---|
| TV view (all 5 departments) | `morson-praxis-white.svg` | `morson-group-white.svg` in the ticker, next to the © notice |
| Admin editor | `morson-praxis-white.svg` | `morson-group-logo.svg` in the save bar, next to the © notice |
| Sign-in | `morson-praxis-logo.svg` on the card | `morson-group-logo.svg` ("A Morson Group company") |

Every logo has clear space on all sides of at least the width of the "s" in the wordmark (Brand Toolkit p.37).

The Praxis wordmarks are about 9.9:1. The header shows the logo at roughly 20% of the screen width. Dark headers use the white wordmark. Light surfaces, such as the sign-in card, use the full-colour Praxis logo and the Group logo. Every logo keeps clear space around it.

The notice `© 2026 Morson Group. Morson Praxis™ — All rights reserved.` sits at the right-hand end of the TV ticker and in the admin page footer.

To swap in new artwork **without changing any HTML or CSS**, do either of these:

- **PNG:** save it with the same name and a `.png` extension, for example `public/assets/morson-praxis-white.png` or `public/assets/morson-group-logo.png`. The server then automatically serves the PNG at the existing `.svg` URL.
- **SVG:** overwrite the `.svg` file.

The CSS never recolours, filters or adds a shadow to the logo.

---

## Project structure

```
src/server.js          entry point (npm start)
src/app.js             Express app, API routes and permission checks
src/db.js              SQLite (node:sqlite): dashboard_state, users, audit_log
src/auth.js            scrypt password hashing, signed session cookies, roles
src/validation.js      JSON validation and normalisation
src/news.js            news fetch, RSS/Atom and HTML headline parsing, fallback
public/index.html      TV view          public/admin.html  admin editor
public/styles.css      brand styles     public/admin.js    admin logic
public/app.js          rotation, rendering, keys and ticker
public/metrics.js      shared monthly/YTD maths (browser and Node)
public/assets/         Morson Praxis logos + Morson Group placeholder
data/dashboard.json    dashboard data (seed + mirror)   data/news-fallback.json  ticker fallback
data/morson.db         SQLite database (created at runtime, git-ignored)
tests/dashboard.test.js
```
