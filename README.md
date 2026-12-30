# TravellerLedger — Multi-Vehicle Travel Business Tracker

A **100% JavaScript full-stack web app (HTML/CSS/JS Frontend + Node.js / Express REST API + MongoDB Atlas)** built for tracking travel businesses (Force Traveller, Tempo, Innova, etc.) — deploys free to **Vercel** via **GitHub** and runs offline locally with a zero-setup JSON store (`data/store.json`).

## Quick Start (Local)

1. Install packages once:
   ```powershell
   npm install
   ```
2. Double-click **`start.bat`** (Windows), or run:
   ```powershell
   npm start
   ```
3. Open **http://localhost:8080** in your browser.
4. For **mobile access on the same Wi-Fi**, open `http://<your-computer-ip>:8080` from your phone.

> **First-Time Login Setup:** On first launch, create your admin username and password (min 8 characters). All data, exports, and backups require signing in.

> **Demo Data:** Sample records load on first launch so you can immediately explore charts, tank-to-tank mileage, and P&L reports. Click **Clear & Start Fresh** when ready to enter real data.

## Features

- **Multi-Vehicle Fleet Tracking**: Add and manage multiple vehicles with separate odometers, tank-to-tank mileage cycles, service intervals, document expiry alerts, and a global **All Vehicles / Single Vehicle** switcher in the top bar.
- **Dashboard**: Fleet comparison table (when tracking 2+ vehicles), revenue billed, pending collections, fuel & operating expenses, net profit & margin, total KM run, tank-to-tank mileage (km/L), fuel cost/km, total cost/km, monthly P&L bar chart, expense breakdown donut chart, mileage trend line chart, and smart alerts.
- **Bookings & Trips**: Full CRUD, Per-KM / Fixed Package / Per-Day billing, live balance calculator, advance tracking, one-click **Mark Paid**, linked trip expenses & net trip profit, and printable **Duty Slip / Invoice**.
- **Fueling & Mileage**: Track diesel refills with odometer readings, liters, rate/L, and full-tank flag. Automatically calculates exact **tank-to-tank mileage (km/L)** and **fuel cost per km** per vehicle.
- **Expenses**: Track Toll & FASTag, Driver Bata & Salary, Maintenance & Repair, Oil & Filter, Tyres, Insurance, Permit & Road Tax, Fitness & PUC, Parking, Cleaning & Wash, EMI/Loan, and Misc — optionally linked to a booking.
- **Loans & EMIs**: Track vehicle loans per vehicle with **Loan Type** (`Commercial Vehicle Loan`, `New/Used Vehicle Loan`, `Refinance / Top-Up`, etc.) and **Fixed vs. Floating** interest rates. Track **pending EMIs** with full amortization schedules, record monthly EMIs (auto-logged to Expenses), apply **lump-sum part-payments in the middle of a loan to reduce monthly EMI** (or reduce tenure) with live savings preview, and update floating interest rates with full audit history.
- **KM Running & Service Tracker**: Unified chronological odometer timeline combining Trips, Fuelings, and Manual Empty/Workshop Runs, plus Paid KM vs Dead/Empty KM ratio and per-vehicle service progress bars.
- **Reports & Exports**: Monthly P&L statement, unit economics per KM, category spend bars, and Excel-ready UTF-8 CSV exports (with `Vehicle` column).
- **Fleet & Backup**: Add/edit/delete vehicles, manage login password and active sessions, and download/restore full **JSON Backups**.

## Architecture (100% JavaScript)

| Layer | File(s) | Tech |
| --- | --- | --- |
| Frontend | `static/index.html`, `static/styles.css`, `static/app.js`, `static/charts.js` | Vanilla HTML/CSS/JS SPA + SVG Charts |
| Backend API | `server.js` (local), `api/index.js` (Vercel), `lib/app.js`, `lib/auth.js`, `lib/domain.js` | Node.js + Express REST API |
| Database | `lib/store.js` | **MongoDB Atlas** (`MONGODB_URI`) on cloud / `data/store.json` locally |

### Key API Endpoints

- `GET /api/auth/status`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/change-password`, `POST /api/auth/logout-all`
- `GET|POST /api/vehicles`, `GET|PUT|DELETE /api/vehicles/:id`, `GET|PUT /api/vehicle`
- `GET /api/dashboard?start=YYYY-MM-DD&end=YYYY-MM-DD&vehicle_id=<id|all>`
- `GET|POST /api/bookings`, `GET|PUT|DELETE /api/bookings/:id`, `POST /api/bookings/:id/mark-paid`
- `GET|POST /api/fuelings`, `PUT|DELETE /api/fuelings/:id`
- `GET|POST /api/expenses`, `PUT|DELETE /api/expenses/:id`
- `GET|POST /api/odometer-logs`, `PUT|DELETE /api/odometer-logs/:id`
- `GET /api/km-timeline`
- `GET|POST /api/loans`, `GET|PUT|DELETE /api/loans/:id`, `POST /api/loans/:id/pay-emi`, `POST /api/loans/:id/part-payment`, `POST /api/loans/:id/update-rate`, `DELETE /api/loans/:id/payments/:paymentId`
- `GET /api/export/{bookings|fuelings|expenses|odometer|pnl|loans}.csv`
- `GET /api/backup`, `POST /api/restore`, `POST /api/sample-data`, `POST /api/clear-data`

## Free Cloud Hosting (GitHub + Vercel + Free MongoDB Atlas)

1. **Create a free MongoDB Atlas database** at [mongodb.com/atlas](https://www.mongodb.com/atlas):
   - Choose the **M0 Free** cluster.
   - Under **Database Access**, create a DB user & password.
   - Under **Network Access**, click **Add IP Address → Allow Access from Anywhere (`0.0.0.0/0`)** (required for Vercel serverless dynamic IPs).
   - Click **Connect → Drivers (Node.js)** and copy your `MONGODB_URI` connection string (replace `<password>` with your DB password).
2. **Push this project to GitHub** (`.gitignore` excludes `node_modules/`, `data/`, and `.env*`):
   ```powershell
   git init
   git add .
   git commit -m "Initial TravellerLedger (Node.js + MongoDB)"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
3. **Deploy on Vercel**:
   - Go to [vercel.com](https://vercel.com) → **Add New → Project** → import your GitHub repo.
   - Under **Environment Variables**, add:
     - `MONGODB_URI` = your MongoDB Atlas connection string
     - `MONGODB_DB` = `traveller_ledger` *(optional)*
   - Click **Deploy**. Open your live URL and complete the one-time **Admin Account Setup**!

## Security

- Passwords are hashed with **Node.js `crypto.scryptSync`** and random 16-byte per-user salts, verified with `crypto.timingSafeEqual`.
- Sessions use opaque tokens stored as **SHA-256 hashes** and sent via **`HttpOnly; SameSite=Lax`** cookies (`Secure` automatically enabled over HTTPS on Vercel).
- Every data, CSV export, backup, and restore route requires authentication (`401` when logged out). Login attempts are rate-limited (`429` after 5 failures) and state-changing requests enforce same-origin checks (`403`).
- Backups exclude user/session records so restoring data never overwrites your login.
