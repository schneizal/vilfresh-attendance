# VilFresh Attendance

Employee face recognition attendance and online logbook Progressive Web App (PWA) for **VilFresh** (*Laymen Agro Ventures Pvt. Ltd.*).

**Live App:** https://vilfresh-attendance.vercel.app

## Features

- **On-device face recognition & liveness:** Browser-based recognition using `@vladmandic/face-api` (128-d vectors) with a guided 4-angle auto-capture enrollment flow (`Straight -> Left -> Right -> Chin Up`), camera selector, and 2-frame liveness check.
- **Locked Kiosk Mode with offline queue:** Pair any tablet or phone via a single-use 6-digit Admin PIN (time-limited, lockout-protected, remotely revocable). Scans queue offline and auto-sync when connectivity returns.
- **Live GPS-only Remote Check-In:** Employees can check in remotely using live device GPS only (no manual location entry), stored separately in `exception_attendance_logs` for Admin/Owner review and approval.
- **3-tier RBAC & 1-tap account approvals:** Owner, Administrator, and Employee roles backed by Supabase Row-Level Security (RLS). Includes one-time `/setup` for the Owner account, self-service **Request Access** with 1-tap approval, and direct account creation.
- **Shifts, late tracking & payroll export:** Per-employee check-in/check-out schedules and working days, automatic late detection with a 15-minute grace window, late track records, Absent view, and date-range CSV payroll export.
- **Free PWA Web Push notifications:** Lock-screen push alerts via VAPID (`web-push`) for late arrivals, remote exceptions, and account approval requests.
- **Installable PWA:** Clean white-and-green mobile-friendly interface installable on Android, iOS, Windows, and macOS.

## Tech Stack

- **Framework:** Next.js 15, React 19, TypeScript
- **Styling:** Tailwind CSS v4
- **Face Recognition:** `@vladmandic/face-api`
- **Database & Auth:** Supabase PostgreSQL with Row-Level Security (RLS)
- **Notifications:** Web Push API (`web-push` + Service Worker)
- **Hosting:** Vercel

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env.local` and fill in your credentials:
   ```bash
   cp .env.example .env.local
   ```
   To generate VAPID keys for Web Push notifications:
   ```bash
   npx web-push generate-vapid-keys
   ```
   Optionally set `INITIAL_OWNER_EMAIL` to lock the first-visit `/setup` page to a specific Owner email address.

3. Apply the database schema in `supabase/schema.sql` to your Supabase PostgreSQL project.

4. Start the development server:
   ```bash
   npm run dev
   ```
