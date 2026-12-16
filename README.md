# Tolv

**Personal Expense Ledger** — A fast, offline-first, multi-wallet Progressive Web App (PWA) with headless quick-logging shortcuts for iOS and Android.

**App:** [tolv.vercel.app](https://tolv.vercel.app) · **Privacy Policy:** [tolv.vercel.app/privacy.html](https://tolv.vercel.app/privacy.html)

## Overview

Most expense trackers fail at the point of purchase: unlocking your phone, opening an app, waiting for a session to load, and filling out a form adds too much friction for small everyday transactions.

Tolv eliminates that friction with a two-layer design:
1. **Instant Offline-First PWA:** Hydrates synchronously on launch from local cache, applies optimistic balance updates immediately, queues offline mutations in a resilient outbox, and reconciles with the cloud in the background.
2. **Headless Shortcut Ingestion:** A stateless serverless API powers native quick-logging on both **iOS** (Apple Shortcuts) and **Android** (PWA Launcher Shortcuts & HTTP Shortcuts) so expenses can be recorded in seconds from anywhere on the device.

## Core Capabilities

- **Multi-Wallet & Multi-Currency Ledger:** Track cash, UPI, bank, and card wallets across 143 currencies with live FX rate caching, cross-currency transfers, and up to 3-decimal precision.
- **Tactile Keypad & Offline Sync:** Fast expense, income, and transfer entry with quick-add chips, recurring transaction presets, instant balance previews, and a cross-tab outbox queue backed by IndexedDB and `localStorage`.
- **Split & Reimbursable Expenses:** Built-in split presets (`1/2`, `1/3`, `1/4`, `1/n`, `All Owed`, `Custom`) track your personal share, monitor pending amounts owed, record partial or full settlements, and exclude reimbursements from Insights income and personal spend totals.
- **Cross-Platform Quick Shortcuts:**
  - **iOS:** One-tap Apple Shortcut installer with revocable per-user tokens, live wallet/category menus, and fuzzy matching—triggerable via Action Button, Back Tap, Control Center, Lock Screen, Home Screen, or Siri.
  - **Android:** Dual-option setup offering zero-app **PWA Launcher Shortcuts** (*Log Expense*, *Log Income*, *Split Expense* pinned directly to the Home Screen) and a 1-tap personalized **HTTP Shortcuts** config for headless Quick Settings Tile, Lock Screen, and Back Tap logging.
- **Insights & Statement Export:** Flexible period windows (`7D`, `This Month`, `Last Month`, `30D`, `90D`, `All`, `Custom`), interactive category breakdowns, spending rhythm and weekday/time-of-day habit analytics, monthly budget guardrails, UTF-8 CSV export, and 1-tap formatted HTML statements.
- **Theme Studio:** 13 curated dual-mode theme families plus a custom theme builder with automatic WCAG AA contrast rescue, tactile/flat surface modes, pre-paint theme caching, and cloud preference sync.
- **Zero-Dependency Sound & Haptics:** Synthesized Web Audio API keypad feedback and cross-platform haptics with persistent mute control and privacy balance masking.

## Quick Shortcuts (Using Tolv)

### iOS
1. Sign in at [tolv.vercel.app](https://tolv.vercel.app) and open **Settings → Shortcut Setup**.
2. Tap **Copy Personal URL & Install Shortcut**, paste your URL into Apple Shortcuts when prompted, and tap **Add Shortcut**.
3. Trigger **Tolv** from the Action Button, Control Center, Lock Screen, Back Tap, Home Screen, or Siri.

### Android
1. Sign in at [tolv.vercel.app](https://tolv.vercel.app) and open **Settings → Shortcut Setup → Android**.
2. **Option 1 (No App Needed):** Install Tolv from Chrome (**⋮ → Install app**), then long-press the Tolv icon to drag **Log Expense**, **Log Income**, or **Split Expense** onto your Home Screen as 1-tap icons.
3. **Option 2 (Headless Quick Tile / Back Tap):** Download your pre-configured `tolv-android-shortcut.json`, import it into the open-source **HTTP Shortcuts** app, and pin **Tolv Quick Log** to your Quick Settings shade, Home Screen, Lock Screen, or Back Tap.

## Architecture & Security

- **Frontend:** React 19, Vite 6, and Tailwind CSS v4 with modular state contexts (`WorkspaceProvider`), dedicated domain hooks, split analytics engines, and responsive mobile, tablet, and desktop layouts.
- **Backend & Edge:** Vercel Serverless Functions handling headless shortcut ingestion (`/api/shortcut`), live FX rates (`/api/rates`), and scheduled database health checks (`/api/keepalive`).
- **Data & Auth:** Supabase PostgreSQL with Google OAuth 2.0 and strict Row-Level Security (RLS) isolating every user's ledger.
- **Hardening:** Strict `X-Shortcut-Token` header authentication, `service_role`-gated database RPCs, SHA-256 hashed rate-limit/cache keys, deterministic wallet row locking, strict Content Security Policy (CSP) headers, and 12 automated unit test suites covering ledger integrity, splits, currencies, analytics, themes, and shortcuts.

## Ownership & License

**Copyright © 2026 Kalp Patel. All Rights Reserved.**

This repository and its contents—including all source code, architecture, UI/UX design system, branding, and assets—are **private and proprietary**. No part of this project may be copied, forked, modified, redistributed, sublicensed, or deployed for personal or commercial use without prior written permission from the author.