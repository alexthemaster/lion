# Lion — local personal expense dashboard

A lightweight, self-contained web dashboard for your personal finances. It imports
Raiffeisen bank statements (`.xlsx`) and Pluxee meal-ticket lists (`.pdf`),
stores everything in a local SQLite file, categorizes transactions automatically, and
shows where your money goes by month, year, category and merchant.

> **Note:** this project was written entirely by AI coding agents as a personal tool.
> It comes with no warranty or support.

### Why "Lion?"

Four reasons, none of them profound:

1. **It guards your data.** The SQLite file lives on your server. No cloud, no third-party API, no telemetry. The lion sits on the database and growls at anyone who tries to touch it without permission.

2. **It eats spreadsheets.** I used to track expenses in an ugly spreadsheet. Tedious manual work. Now the lion hunts my `.xlsx` and `.pdf` files, digests them, and gives me pretty(er) charts — with the same month, year and all-time views my spreadsheet had, minus the manual formulas.

3. **Short, memorable.** It beats "personal-finance-dashboard-v2-final-real-this-time."

4. **The currency.** The Romanian leu (plural _lei_) literally means "lion." This app imports my bank statements and Pluxee meal tickets — it literally runs on _lei_. 🦁

---

## Features

- **Zero npm dependencies, no build step, no CDNs.** The server uses only Node.js built-ins; the UI is plain HTML/CSS/JavaScript with hand-drawn SVG charts.
- **All data is stored securely on the server.** The browser only talks to the Node.js server, which keeps the SQLite database and listens on `127.0.0.1` by default. Remote access can be provided securely through a private reverse proxy such as Caddy over Tailscale; the browser loads no external resources.
- **Safe to re-import.** Duplicate transactions are skipped automatically, and every import can be undone from the UI.
- **Manual changes stick.** Category changes you make by hand are never overwritten by automatic categorization.
- **Clean URLs.** Pages live at `/dashboard`, `/transactions`, `/categories` and `/import` (no `#` fragments), with back/forward, refresh and deep links supported. Old `#/...` links redirect automatically.
- **Day/night themes.** The sidebar switch toggles light and dark mode, saves the choice in `localStorage` (`lion-theme`, migrating the old `ledger-theme` key) and follows the OS colour scheme until a choice is made.

---

## Quick links

- [📸 Screenshots](#screenshots) — Dashboard, Transactions, Categories, Import pages

---

## Quick start

Requires **Node.js 22.5 or newer** (for the built-in `node:sqlite` module; tested on Node 26.15.1) and a current browser.

```bash
npm start
# → Lion is running at http://127.0.0.1:3000
```

Open <http://127.0.0.1:3000>. The database is created automatically at `data/finance.db` and seeded with sensible default categories and keyword rules. It starts empty until you import your own files.

---

## Run with Docker

A `Dockerfile` is included. The image is based on `node:24-alpine`, runs as user `node` (UID 1000), binds to `0.0.0.0:3000` inside the container, and expects the SQLite database at `/data/finance.db` (a `VOLUME`).

**Add to your existing `docker-compose.yml`:**

```yaml
services:
  lion:
    build: ./lion # or path to the cloned repo
    restart: unless-stopped
    # ports:                # uncomment only for direct host access (not needed behind a proxy)
    #   - "127.0.0.1:3000:3000"
    volumes:
      - lion-data:/data # named volume (recommended)
      # - ./data:/data     # or host bind mount (chown -R 1000:1000 ./data first)
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3000/api/meta >/dev/null"]
      interval: 30s
      timeout: 3s
      retries: 3
      start_period: 5s

volumes:
  lion-data: # create this named volume
```

**Behind a reverse proxy (Caddy, Traefik, Nginx Proxy Manager, etc.):**

- Do **not** publish `ports` in compose.
- Connect `lion` to the same Docker network as your proxy.
- Proxy to `lion:3000` (the internal port).

```caddyfile
# Caddy example
lion.example.ts.net {
  reverse_proxy lion:3000
}
```

**Environment variables:**

| Variable       | Default             | Purpose                       |
| -------------- | ------------------- | ----------------------------- |
| `PORT`         | `3000`              | Internal HTTP port            |
| `HOST`         | `0.0.0.0`           | Bind address inside container |
| `LEDGER_DB`    | `/data/finance.db`  | SQLite database path          |
| `LOG_REQUESTS` | `1` (on)            | Set to `0` to disable request logging (`method path status duration`) |

No `npm install` step is needed: Lion has zero dependencies. The image contains only Node.js and the app files. Container logs are on stdout; use `docker compose logs -f lion` to follow startup, import and error messages.

---

## Try the demo data

The `samples/` folder contains synthetic example files — all names, addresses, account numbers, card numbers and transactions are fictional. To explore the dashboard with them without touching your own ledger, run:

```bash
npm run demo
```

This imports the samples into a separate database (`data/demo.db` by default) and starts the server on the same port. Delete `data/demo.db*` while the server is stopped to reset the demo. Regenerate the sample files at any time with `node scripts/generate-samples.js`. To start over with an empty ledger, stop the server and remove `data/finance.db` (and any `finance.db-wal` / `finance.db-shm` files).

---

## Import files

Use the **Import** page in the UI (drop files onto the upload box or click to browse), or import from the command line:

```bash
node scripts/import.js samples/bank-statement.xlsx samples/pluxee-meal-tickets.pdf
node scripts/import.js --db /path/to/other.db file1.xlsx file2.pdf
npm run import -- file1.xlsx file2.pdf
```

The CLI prints how many transactions were added or skipped, plus the auto-categorization summary. Starting the server is not required for CLI imports (do not run both against the same database at the same time).

---

## Configuration

| Variable    | Default           | Purpose                                              |
| ----------- | ----------------- | ---------------------------------------------------- |
| `PORT`      | `3000`            | HTTP port                                            |
| `HOST`      | `127.0.0.1`       | Bind address (keep local unless you need LAN access) |
| `LEDGER_DB` | `data/finance.db` | SQLite database path                                 |

The demo script also reads `DEMO_DB` (default `data/demo.db`) for its separate database.

```bash
PORT=4000 LEDGER_DB=~/ledger-2027.db node server.js
PORT=4001 DEMO_DB=/tmp/ledger-demo.db npm run demo
```

To back up your data, copy `data/finance.db` while the server is stopped.

---

## Supported files

### Raiffeisen bank statement — `.xlsx`

The Raiffeisen "Extras de cont" workbook (`.xlsx`; `.xlsm` accepted). The parser reads the workbook directly with Node's built-in `zlib` (no Excel library required), extracts the account holder, IBAN, statement period, and each transaction's date, description/counterparty and amount.

- Debits become negative amounts (expenses); credits become positive amounts (income).
- The counterparty is canonicalized for grouping: store numbers, legal suffixes and cities are stripped (e.g. `PROFI DEMO 101 ORADEA` → `PROFI DEMO`, `PayU*eMAG.ro ROMANIA` → `EMAG`, `SRL` suffixes and `Bucuresti` removed).
- Rows whose description contains **"Transfer intre conturile proprii"** are imported as **excluded** internal transfers: they appear under "Show excluded" on the Transactions page but are left out of totals. You can include or exclude any transaction yourself with the eye button on that page.
- Summary/total rows in the statement are ignored.

### Pluxee meal-ticket list — `.pdf`

The Pluxee app exports the "Lista tranzacții" report as a PDF.

- Text is extracted in pure JavaScript from the PDF's content streams (including compressed streams), so no `pdftotext` or other system tool is needed. The PDF must contain real text, not scanned images. It must follow the Pluxee list layout (transaction date, details, amount; the top-up line is recognized as a positive amount).
- Pluxee expenses are negative; the top-up ("Alimentare") is positive income.
- Re-importing the same PDF only adds the transactions that are new.

Files are detected by extension and magic bytes. Unsupported or malformed files are reported per file in the UI result cards (or CLI output) without aborting the rest of the batch. Upload limit: 25 MB per file (batch body limit 36 MB).

---

## Dashboard

- Shared period controls on Dashboard and Transactions: **year** (including _All time_), **month** (or _All months_), and **source** (_All_, _Bank_, _Meal tickets_). Choosing _All time_ aggregates every year in the ledger; the monthly chart then sums each calendar month across years and month selection is disabled.
- Summary cards: income, expenses, net cash flow, savings rate, each with comparison to the previous month (or previous year when viewing all months; the all-time view shows totals across all years).
- **Cash flow** chart: SVG grouped bars for income vs expenses for all 12 months; hover a month for a tooltip; click a bar to focus the dashboard on that month (click again or the × chip to clear).
- **Spending by category**: SVG donut with amounts, counts and percentages; click a slice or legend row to open the filtered transaction list.
- **Top merchants**: ranked by spending, with share of total spending; click to see that merchant's transactions.
- **Largest expenses** and a **yearly overview** table (click a year to switch to it).

---

## Transactions

- Search by merchant or description (debounced, with a clear button and `Esc` support).
- Filter by type (all / expenses / income), category (including _Uncategorized_), and toggle **Show excluded**; active filters are summarized and can be reset in one click.
- Sort by date (_Newest first_ / _Oldest first_) or by amount (_Largest first_ / _Smallest first_, comparing absolute amounts).
- Change a transaction's category inline — this marks it **Manual** and it will not be overwritten by auto-categorization. Choosing _Uncategorized_ clears it.
- Toggle exclusion per transaction (eye button). Excluding an auto-categorized transaction clears its category; un-excluding runs auto-categorization if the row has no manual category.
- Pagination with **Load more** (25 at a time).

---

## Categories & auto-categorization

- Manage categories on the **Categories** page: emoji, name, color (14 presets plus a custom color picker), keywords, and delete. A category card shows total spent, received and transaction count. Click anywhere on a category card (or its _View transactions_ link) to jump to the Transactions page filtered to that category; the pencil button edits the category instead.
- **Built-in keywords** ship for all default categories with priority 100. **Your keywords** have priority 0, so they always beat the built-in ones; longer phrases win over shorter ones; ties break by creation order.
- Matching is case- and diacritic-insensitive and matches whole words against the canonical merchant and description. Separate keywords with commas or new lines.
- Categories with `fallback_income` (default **Other Income**) catch positive amounts that no other rule matches.
- The built-in **Eating Out** keywords include the company canteen (`ANDREAS STIHL`) and workplace vending machines (`INDECO SOFT`). Salary from `ANDREAS STIHL POWER TOOLS` still lands in **Salary** because the longer keyword wins.
- The built-in **Car & Maintenance** category covers auto parts, repairs, tyres, inspections, car washes and road vignettes (`AUTO`, `AUTOSERVICE`, `PIESE AUTO`, `AUTOMOBILUS`, `ROVINIETE`, `ANVELOPE`, `VULCANIZARE`, `ITP`, `REVIZIE`, `CAR WASH`, …).
- The built-in **Vaping & Smoking** category covers vape shops, tobacco/cigarette shops and smoking accessories (`VAPING`, `VAPE`, `TOBACCO`, `TUTUN`, `TIGARI`, `CIGARETTE`, `IQOS`, `HOOKAH`, `SHISHA`, …). There is no default subscriptions/digital category.
- The built-in **Installments** category covers non-bank financial institutions and buy-now-pay-later installments (`HEYBLU`, `IFN`).
- Auto-categorization runs after every import, after category changes, on _Re-run rules_, and when un-excluding an unassigned transaction. It **never overwrites manual assignments** and leaves excluded transactions uncategorized.
- Deleting a category removes it from its transactions (including manual ones in that category) and re-runs auto-categorization with the remaining rules.
- Updating a category keeps the priority of existing keywords (even if you change their case or diacritics) and gives priority 0 to newly added keywords.

---

## Import history & undo

- The **Import** page lists every import with source, local timestamp, count added, count skipped as duplicates, and how many transactions from that import remain in the ledger.
- **Undo** removes all transactions added by that import (with a confirmation). The original file can be imported again later.
- Transaction identity is a SHA-1 fingerprint over source, date, signed amount, canonical merchant, normalized description, and occurrence index (so two genuinely identical purchases on the same day are both kept). Existing fingerprints are skipped.

---

## Display conventions

- Amounts are shown in RON as `1,234.50 RON`; income is green with a `+` sign, expenses dark with a `-` sign.
- Dates use `2 Nov 2026` style. Import timestamps are stored in UTC and shown in local time.
- Default categories: Groceries, Eating Out, Transport & Fuel, Car & Maintenance, Shopping, Bills & Utilities, Installments, Home & Garden, Vaping & Smoking, Other, Salary, Meal Tickets, Other Income.

---

## Tests

```bash
npm test
```

Runs Node's built-in test runner (23 tests) covering the XLSX/PDF parsers against the sample files, categorization rules and normalization, the service layer (import, dedupe, undo, manual overrides, category lifecycle, dashboard aggregations including all-time), and an end-to-end HTTP/API flow including SPA route fallback and static asset serving.

---

## HTTP API overview

All endpoints accept and return JSON. Errors use `{ "error": "message" }` with an appropriate 4xx/5xx status.

| Method & path                                                                                                        | Purpose                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/meta`                                                                                                      | Categories (with keywords), years, sources and totals for the sidebar                                                                                                                                                                     |
| `GET /api/dashboard?year=&month=&source=`                                                                            | Summary, comparison, 12 monthly buckets, category breakdown, top merchants, yearly overview, largest expenses (`year=all` aggregates every year; month is ignored)                                                                        |
| `GET /api/transactions?year=&month=&source=&category=&merchant=&search=&type=&includeExcluded=&sort=&limit=&offset=` | Filtered, paginated transaction list (`year=all` or omitted = every year; `category` = id, `uncategorized`, or omit; `type` = `expense`/`income`; `sort` = `date_desc` (default), `date_asc`, `amount_desc`, `amount_asc`; `limit` ≤ 200) |
| `PATCH /api/transactions/:id`                                                                                        | `{ categoryId?: number \| null, excluded?: boolean }` — manual category override or exclusion toggle                                                                                                                                      |
| `POST /api/transactions/auto-categorize`                                                                             | Re-run keyword rules over all non-manual, non-excluded transactions                                                                                                                                                                       |
| `GET /api/categories`                                                                                                | Categories with stats and keywords                                                                                                                                                                                                        |
| `POST /api/categories`                                                                                               | `{ name, color?, emoji?, keywords? }` — create category and run auto-categorization                                                                                                                                                       |
| `PUT /api/categories/:id`                                                                                            | Update name/color/emoji/keywords and re-run auto-categorization                                                                                                                                                                           |
| `DELETE /api/categories/:id`                                                                                         | Delete category; affected transactions lose it and rules re-run                                                                                                                                                                           |
| `POST /api/import`                                                                                                   | `{ files: [{ name, data: "<base64>" }] }` — import one or more files                                                                                                                                                                      |
| `GET /api/imports`                                                                                                   | Import history with remaining transaction counts                                                                                                                                                                                          |
| `DELETE /api/imports/:id`                                                                                            | Undo an import (removes its transactions and history entry)                                                                                                                                                                               |

On `/api/dashboard`, query parameters left out fall back to the latest year, all months and all sources. Unknown `source` values are ignored; unknown `year`/`month` fall back to the latest available selection. Pass `year=all` (on either endpoint) to aggregate every year; in all-time mode the dashboard ignores `month` and sums each calendar month across years for the chart.

---

## Project structure

```
server.js              HTTP server, static files, API routing
src/
  db.js                SQLite schema, seed categories & built-in rules
  categorize.js        Normalization, merchant canonicalization, rule matching
  service.js           FinanceService: imports, dashboard, transactions, categories
  errors.js            AppError helper
  parsers/
    index.js           File type detection/dispatch
    zip.js, xlsx.js    ZIP central directory + XLSX workbook parsing (pure JS)
    pdf.js             PDF object/stream parsing and text extraction (pure JS)
    bank-xlsx.js       Raiffeisen "Extras de cont" → transactions
    pluxee-pdf.js      Pluxee PDF list → transactions
    util.js            Shared parsing helpers (dates, amounts, text cleanup)
scripts/import.js      CLI import
scripts/demo.js        Load synthetic samples into data/demo.db and start the server
scripts/generate-samples.js
                       Regenerate the synthetic sample files
public/
  index.html           SPA shell, inline SVG icon sprite, dialogs
  styles.css           Complete responsive styling (light/dark themes, dark sidebar)
  app.js               Vanilla JS SPA: router, API client, views, charts, dialogs
test/                  node:test suites (parsers, categorize, service, HTTP server)
samples/               Synthetic example bank XLSX and Pluxee PDF
data/finance.db        Local SQLite database (created empty on first run; gitignored)
data/demo.db           Separate demo database created by npm run demo (gitignored)
```

---

## Screenshots

### Dashboard

![Dashboard](assets/dashboard.png)

### Transactions

![Transactions](assets/transactions.png)

### Categories

![Categories](assets/categories.png)

### Import

![Import](assets/import.png)

---

## Notes & limitations

- Formats are tailored to the Raiffeisen "Extras de cont" XLSX and Pluxee "Lista tranzacții" PDF layouts. Other banks' or other layouts' documents are rejected with a clear error rather than imported incorrectly.
- Scanned/image-only PDFs are not supported (no OCR).
- RON is the only display currency; no currency conversion is performed.
- Single-user tool: there is no login or multi-user access control. Keep it on localhost or behind a private access layer such as Caddy over Tailscale; do not expose it directly to the public internet.
- The database is stored unencrypted in `data/finance.db`; protect it like any other personal financial record.
