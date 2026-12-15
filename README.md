# Tolv

A multi-wallet personal expense tracker and Progressive Web App (PWA) with a serverless webhook API for Apple Shortcuts.

**Production:** [tolv.vercel.app](https://tolv.vercel.app) · **Privacy Policy:** [tolv.vercel.app/privacy.html](https://tolv.vercel.app/privacy.html)

## Overview

Logging small daily transactions often fails because opening an app, waiting for authentication, and navigating forms introduces too much friction.

Tolv solves this in two ways:
1. **Headless Ingestion (`/api/shortcut`):** A stateless Vercel Serverless Function that lets Apple Shortcuts (triggered via Action Button, Control Center, Lock Screen, Home Screen, or Siri) fetch live account metadata and commit transactions directly to PostgreSQL.
2. **Optimistic Offline-Ready PWA:** A React 19 web client that hydrates synchronously from `localStorage`, applies optimistic balance updates, queues offline entries, and reconciles with Supabase in the background.

## Key Features

- **Tactile Keypad & Multi-Wallet Tracking:** Fast expense, income, and inter-wallet transfer entry with quick-add chips (`+₹50`, `+₹100`, `+₹500`, `+₹1k`), recurring presets, and instant balance previews.
- **Split & Reimbursable Expenses:** Built-in split presets (`1/2`, `1/3`, `1/4`, `1/n`, `All Owed`, `Custom`) track your personal share (`my_share`), monitor pending amounts owed, record partial or full payback settlements (`split_parent_id`), and exclude reimbursements from Insights income and personal spend averages.
- **Apple Shortcuts Integration:** One-tap iCloud Shortcut setup with revocable per-user security tokens and fuzzy wallet/category matching (works with Action Button, Control Center, Lock Screen, Home Screen, or Siri).
- **Organized Insights & CSV Export:** Period presets (`7D`, `This Month`, `Last Month`, `30D`, `90D`, `All`, `Custom`), interactive SVG category donut, spending rhythm chart, weekday equalizer, time-of-day & spend-tier habits, current-month budget guardrails, and UTF-8 BOM CSV export.
- **Custom Accounts & 110+ Icon Library:** Searchable emoji picker with custom keyboard emoji input, vibrant swatch colors, and optional monthly category limits.
- **Zero-Dependency Sound & Haptics Engine:** Synthesized Web Audio API keypad pops, chimes, and cross-platform haptics (Vibration API + iOS 17.4+ Taptic switch fallback) with a persistent mute toggle.
- **Obsidian & Electric Lime Theme:** Auto (system), Light, and Dark modes with fixed viewport locking, accessible focus rings, reduced-motion support, and persistent privacy balance masking.

## Architecture

- **Frontend (`src/`):** React 19, Vite 6, and Tailwind CSS v4. Modularized into view tabs, shared UI controls/modals, analytics computation, offline ledger reconciliation, theme/icon constants, and Web Audio synthesis.
- **Serverless API (`api/`):** Node.js handlers deployed on Vercel:
  - `api/shortcut.js`: Normalizes JSON, URL-encoded form data, or shorthand query strings from Apple Shortcuts, resolves fuzzy wallet/category matches, and invokes database RPCs.
  - `api/keepalive.js`: Triggered daily at `08:00 UTC` via Vercel Cron (`vercel.json`) to run a lightweight RPC ping and prevent Supabase project hibernation (supports optional `CRON_SECRET` Bearer auth).
- **Database & Auth:** Supabase (PostgreSQL + Google OAuth 2.0). All tables enforce Row-Level Security (RLS) scoped to `auth.uid() = user_id`.

## Repository Structure

```text
tolv/
├── api/
│   ├── keepalive.js                        # Daily cron handler to prevent database pausing
│   └── shortcut.js                         # Webhook endpoint for Apple Shortcuts
├── public/
│   ├── favicon.svg                         # Vector application icon
│   ├── logo.png                            # 512x512 PWA icon
│   ├── manifest.json                       # Web App Manifest
│   └── privacy.html                        # Static privacy policy for OAuth verification
├── src/
│   ├── components/
│   │   ├── AccountsTab.jsx                 # Account carousel, search/type/split filters, and feed
│   │   ├── Controls.jsx                    # BrandLogo, NavIcon, BottomSheet, IconPicker, SplitSharePicker
│   │   ├── InsightsTab.jsx                 # Overview, Breakdown donut/budgets, and Habits analytics
│   │   ├── KeypadTab.jsx                   # Fast entry keypad, presets, split selector, and live balances
│   │   ├── Modals.jsx                      # AuthScreen, AccountModal, CategoryModal, TransactionModal
│   │   └── SettingsTab.jsx                 # Theme/sound toggles, Shortcut setup, and category budgets
│   ├── analytics.js                        # Session hydration, date windows, splits, and spending analytics
│   ├── App.jsx                             # Core application state, sync queue, SW updates, and ErrorBoundary
│   ├── constants.js                        # Obsidian & Electric Lime tokens, defaults, and 110+ icon catalog
│   ├── index.css                           # Viewport lock, tactile dock styling, focus rings, and motion rules
│   ├── ledger.js                           # Offline queue reconciliation and transactional balance mutations
│   ├── main.jsx                            # Application entry point
│   ├── sounds.js                           # Web Audio API sound synthesizer and haptics
│   └── supabaseClient.js                   # Supabase client singleton
├── supabase/
│   └── migrations/
│       └── 001_add_split_expenses.sql      # Schema migration for my_share and split_parent_id
├── tests/
│   ├── ledger.test.js                      # Offline queue retry and balance integrity tests
│   └── split.test.js                       # Split share, settlement summary, and Insights exclusion tests
├── .oxlintrc.json                          # Oxlint ruleset
├── index.html                              # App shell, pre-paint theme script, and iOS Web Clip icon generator
├── package.json                            # Dependencies and build scripts
├── vercel.json                             # Cron definitions and SPA/API routing rewrites
└── vite.config.js                          # Vite and PWA bundler configuration
```

## Webhook API Reference

All requests to `/api/shortcut` should authenticate via the `X-Shortcut-Token` HTTP header (query parameter `?token=` is deprecated and emits a deprecation warning header).

### 1. Retrieve Account Metadata (Read-Only)
```http
GET /api/shortcut
X-Shortcut-Token: <SHORTCUT_TOKEN>
```
Returns active wallets and categories in both lowercase and TitleCase keys to populate dynamic selection menus across iOS versions.

**Response (`200 OK`, `application/json`):**
```json
{
  "types": ["Expense", "Income"],
  "wallets": ["UPI", "Cash"],
  "categories": ["Food & Drinks", "Groceries", "Transport", "Shopping"],
  "Expense": ["Food & Drinks", "Groceries", "Transport", "Shopping"],
  "Income": ["Income & Allowance"]
}
```

### 2. Record Structured Transaction (Recommended)
```http
POST /api/shortcut
Content-Type: application/json
X-Shortcut-Token: <SHORTCUT_TOKEN>
```
Accepts JSON, `application/x-www-form-urlencoded`, or shorthand `q` inside `POST` payloads. Fuzzy-matches wallet and category names (stripping emojis and whitespace) before falling back to the primary wallet/category.

**Request Body:**
```json
{
  "amount": 150,
  "wallet": "UPI",
  "category": "Food & Drinks",
  "type": "expense",
  "note": "Lunch"
}
```

**Response (`200 OK`, `text/plain`):**
```text
✅ -₹150 • Food & Drinks
💳 UPI: ₹2,850.00
```

### 3. Legacy Shorthand Query (Deprecated)
```http
GET /api/shortcut?token=<SHORTCUT_TOKEN>&q=<ENCODED_STRING>
```
> **Deprecated:** State-mutating `GET` requests and `?token=` query parameters emit `Deprecation: true` / `Warning` headers. Set `ALLOW_LEGACY_GET_SHORTCUT=false` in Vercel to block state-mutating `GET` calls once all devices use `POST` + `X-Shortcut-Token`.

## Database Schema

Configure a Supabase project with the following tables and RPC functions (and apply `supabase/migrations/001_add_split_expenses.sql` for split expense support):

### Tables

- **`user_settings`**
  - `user_id` (`uuid`, Primary Key, references `auth.users`)
  - `currency` (`text`, default `'₹'`)
  - `shortcut_token` (`text`, unique)
- **`wallets`**
  - `id` (`uuid`, Primary Key, default `gen_random_uuid()`)
  - `user_id` (`uuid`, references `auth.users`)
  - `name` (`text`), `type` (`text`), `balance` (`numeric`, default `0`), `color` (`text`), `icon` (`text`)
  - `created_at` (`timestamptz`, default `now()`)
- **`categories`**
  - `id` (`uuid`, Primary Key, default `gen_random_uuid()`)
  - `user_id` (`uuid`, references `auth.users`)
  - `name` (`text`), `type` (`text`: `'expense'` | `'income'`), `icon` (`text`), `color` (`text`)
  - `monthly_budget` (`numeric`, nullable)
  - `created_at` (`timestamptz`, default `now()`)
- **`transactions`**
  - `id` (`uuid`, Primary Key, default `gen_random_uuid()`)
  - `user_id` (`uuid`, references `auth.users`)
  - `wallet_id` (`uuid`, references `wallets.id` on delete cascade)
  - `to_wallet_id` (`uuid`, nullable, references `wallets.id` on delete set null)
  - `category_id` (`uuid`, nullable, references `categories.id` on delete set null)
  - `type` (`text`: `'expense'` | `'income'` | `'transfer'`)
  - `amount` (`numeric`), `my_share` (`numeric`, nullable), `split_parent_id` (`uuid`, nullable, references `transactions.id` on delete set null)
  - `note` (`text`), `source` (`text`: `'app'` | `'shortcut'`)
  - `created_at` (`timestamptz`, default `now()`)

### Required PostgreSQL RPC Functions

- `shortcut_get_meta(p_token text)`: Validates `p_token` against `user_settings.shortcut_token` and returns JSON with `wallets` and `categories`.
- `shortcut_quick_log(p_token text, p_amount numeric, p_wallet_name text, p_category_name text, p_type text, p_note text)`: Validates `p_token`, resolves wallet/category IDs, inserts the transaction with `source = 'shortcut'`, updates `wallets.balance`, and returns `amount`, `wallet_name`, `category_name`, `type`, `currency`, and `new_balance`.
- `keep_alive_ping()`: Returns a lightweight status payload (`SELECT 1`) for the daily cron job.

## Local Development

### Prerequisites
- Node.js >= 18.x
- Supabase project with Google OAuth enabled

### Setup

1. Clone the repository and install dependencies:
   ```bash
   git clone [https://github.com/kalp4/tolv.git](https://github.com/kalp4/tolv.git)
   cd tolv
   npm install
   ```

2. Create a `.env` file in the root directory:
   ```env
   VITE_SUPABASE_URL=https://your-project-ref.supabase.co
   VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
   SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
   ```
   *Configure `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (or `VITE_SUPABASE_PUBLISHABLE_KEY`), and `SUPABASE_SERVICE_ROLE_KEY` (accepts either a Supabase `sb_secret_...` key or legacy `service_role` key; `SUPABASE_SECRET_KEY` is also supported as an alias) in your Vercel project settings. Never prefix the server secret key with `VITE_`. Optionally configure `CRON_SECRET` to lock down `/api/keepalive`, `ALLOW_LEGACY_GET_SHORTCUT=false` to disable state-mutating `GET` calls, and `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`) for distributed rate limiting.*

3. Start the Vite development server:
   ```bash
   npm run dev
   ```

4. Run the test suite:
   ```bash
   node --test tests/*.test.js
   ```

5. Build and preview for production:
   ```bash
   npm run build
   npm run preview
   ```

## iOS Shortcut Configuration

1. Sign in to Tolv and open **Settings → Shortcut Setup**.
2. Tap **Copy Personal URL & Install Shortcut** (or open the [shared iCloud Shortcut template](https://www.icloud.com/shortcuts/d6b44f6847754d37a5b9599c086b5044)).
3. Paste your personal URL when prompted and tap **Add Shortcut**.
4. Trigger **Tolv** any way you prefer on iOS — assign it to the **Action Button**, **Control Center**, **Lock Screen**, **Home Screen**, or run it via **Siri**.

## Author
**Kalp Patel**