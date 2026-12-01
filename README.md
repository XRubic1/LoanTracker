# OpsDesk

**OpsDesk** is a multi-user operations dashboard for loans, reserves, client registry, insurance, worksheets, and team activity — built with **React**, **TypeScript**, **Tailwind CSS**, and **Supabase**. Uses **Supabase Auth** for login/register; each user’s data is isolated. Owners can invite users by email; invited users sign up and then view and interact with the owner’s data.

## Setup

### 1. Create a Supabase project

1. Go to [supabase.com](https://supabase.com) and create a project.
2. Enable **Authentication** (Auth is on by default). Optionally under **Authentication → Providers** disable “Confirm email” if you want immediate sign-in without confirmation.
3. In the dashboard, open **SQL Editor** and run the migrations in order:
   - Run `supabase/migrations/001_initial.sql` (creates `loans` and `reserves`).
   - Run `supabase/migrations/002_auth_multi_user.sql` (adds `owner_id`, `team_members`, and RLS for multi-user).
   - Run `supabase/migrations/003_fix_team_members_rls.sql` (fixes “permission denied for table users” by using JWT email instead of reading `auth.users`).
   - Run `supabase/migrations/004_installment_notes.sql` (adds per-installment notes: `payment_notes` on loans, `deduction_notes` on reserves).
   - Run migrations `005` through `023` in order (includes Worksheet, Clients, company linking, and new-client field migration off insurance).
   - Run `supabase/migrations/024_companies_super_admin.sql` (provisioned companies, invites, super-admin global read).
   - Run `supabase/migrations/025_platform_admins_manage.sql` (super admins can grant/revoke other super admins from the app).
   - Run `supabase/migrations/026_company_client_sharing.sql` (link companies for shared worksheet clients).
   - After `018`, seed platform admin: `INSERT INTO public.platform_admins (email) VALUES ('your@email.com');`
   - Optional: under **Authentication → Providers**, disable public sign-ups so only invited emails can register (the app also blocks sign-up without a pending invite).

### 2. Configure the app

1. Copy `.env.example` to `.env`.
2. In Supabase: **Project Settings → API**.
3. Set in `.env`:
   - `VITE_SUPABASE_URL` — Project URL
   - `VITE_SUPABASE_ANON_KEY` — anon public key
   - `VITE_PLATFORM_ADMIN_EMAILS` — optional comma-separated emails that see the **Super Admin** tab. Must also exist in `platform_admins` table for writes.

## Super Admin & companies

- **Super Admin** tab (platform admins only): create companies, invite team admins by email, **link accounts** on the Companies tab so teams share clients on Worksheet, suspend companies, view all loans and worksheet activity, and manage legacy client-list groups.
- In **local dev** (`npm run dev`), an extra **Super admins** tab lets existing super admins add/remove emails in `platform_admins` (first admin still needs a one-time SQL seed).
- **Team admin**: signs up with the invited email, claims the company, then uses **Users** to invite members (default: Loans tab only; expand access per user).
- **Team members**: configurable tabs; loans-first empty workspace when only Loans is enabled.

Do not commit `.env` (with real keys) to version control.

### BrokerSnapshot API (insurance monitoring)

1. Run migration `supabase/migrations/034_brokersnapshot_monitoring.sql`.
2. Deploy the edge function:
   ```bash
   supabase functions deploy brokersnapshot-sync
   ```
3. In **Supabase Dashboard → Edge Functions → Secrets**, set:
   - `BROKERSNAPSHOT_API_TOKEN` — your BrokerSnapshot API bearer token (never put this in `.env` or frontend code)
   - `CRON_SECRET` — optional shared secret for scheduled invocations
4. Schedule daily sync (6:00 AM UTC recommended):
   - **Dashboard → Edge Functions → brokersnapshot-sync → Schedules**, or
   - Use `pg_cron` + `net.http_post` to call the function URL with header `x-cron-secret: <CRON_SECRET>`
5. Grant team members the **API** tab via **Users → Tab access** to view logs and approve cancellation suggestions.

### File relay (keeps documents out of Supabase egress)

Without it, every document passes through the `portal-upload` function. With it, a Cloudflare Worker (`relay/`) passes documents between the portal and the browser. For downloads the function only sends a short-lived link. Uploads are a separate switch (see below).

Do the steps in this order. The app keeps working after each one.

1. Make a secret of 32 or more random characters and keep it private. It goes in the two places below and nowhere else (never in `.env` or a `VITE_` variable). In PowerShell:
   ```powershell
   [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
   ```
2. Check `ALLOWED_ORIGINS` in `relay/wrangler.toml` matches where the app is opened, then deploy the Worker and give it the secret:
   ```powershell
   cd relay
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put FILE_RELAY_SECRET
   ```
   Note the `https://….workers.dev` address that `deploy` prints.
3. Deploy the web app, so it knows how to use the links.
4. In **Supabase Dashboard → Edge Functions → Secrets**, add `FILE_RELAY_URL` (the Worker address) and `FILE_RELAY_SECRET`, then deploy the function:
   ```powershell
   npx supabase functions deploy portal-upload --project-ref <your-project-ref>
   ```

Do step 4 at a quiet time: once both secrets are set, downloads depend on the Worker, with no automatic fallback. A wrong or half-set pair makes downloads (and document lists) fail. Deploying the function replaces the live one with the copy in your checkout, so make sure it is up to date.

**Check it:** right away, download one document with the browser's Network tab open. The file should come from the `workers.dev` address, and the `portal-upload` responses should be small. A browser tab opened before step 3 still downloads through Supabase until it is reloaded.

**Turn it off:** remove `FILE_RELAY_URL` and `FILE_RELAY_SECRET` from the function secrets. The app goes back to downloading through the function.

#### Uploads through the relay

Covers invoice documents and revised-invoice documents. The function still checks who may upload and blocks a second upload to an invoice, then gives the app a two-minute ticket. The ticket is encrypted and holds the portal key the Worker needs; the portal password stays in Supabase. Afterwards the function looks at the portal's document list to record the result. An upload with no confirmed result shows as **Unconfirmed** and is never retried automatically.

1. Deploy the Worker (`cd relay`, `npx wrangler deploy`), then test one download.
2. Deploy the function: `npx supabase functions deploy portal-upload --project-ref <your-project-ref>`.
3. Deploy the web app.
4. Add the function secret `FILE_RELAY_UPLOADS` with the value `on`, then upload one document you meant to upload anyway and check it in the portal. Portal uploads cannot be undone from OpsDesk.

**Turn uploads off:** remove `FILE_RELAY_UPLOADS`. Downloads stay on the relay.

### 3. Install and run

```bash
npm install
npm run dev
```

Open the URL shown in the terminal (e.g. http://localhost:5173). You’ll see a **Login / Register** page. After signing in, you get the dashboard. To build for production:

```bash
npm run build
npm run preview
```

### 4. Deploy to GitHub Pages

1. In your repo: **Settings → Secrets and variables → Actions**. Add:
   - `VITE_SUPABASE_URL` — your Supabase project URL
   - `VITE_SUPABASE_ANON_KEY` — your Supabase anon key
2. **Settings → Pages**. Under **Build and deployment**:
   - **Source**: choose **GitHub Actions** (not “Deploy from a branch”).
3. Push to `main`; the workflow builds and deploys. The site will be at `https://<username>.github.io/LoanTracker/`.

## Project structure

- `src/` — React + TypeScript source
  - `App.tsx` — Root layout, auth gate, sidebar, pages, modals
  - `contexts/AuthContext.tsx` — Auth state, sign in/up/out, effective owner (for team members)
  - `components/` — Sidebar (with Users tab and Sign out), StatCard, Section, Badge, CheckBox, Modal
  - `components/modals/` — LoanDetailModal, ReserveDetailModal, AddLoanModal, AddReserveModal
  - `pages/` — AuthPage (login/register), OverviewPage, LoansPage, ReservesPage, ClosedPage, UsersPage
  - `hooks/useData.ts` — Load loans/reserves (scoped by auth), mutation helpers
  - `lib/` — Supabase client, DB layer (`supabase-db.ts`), utils
  - `types/` — Loan, Reserve, TeamMember, DB row types
- `supabase/migrations/001_initial.sql` — Base schema (loans, reserves)
- `supabase/migrations/002_auth_multi_user.sql` — owner_id, team_members, RLS
- `index.html` — Vite entry

## Auth and multi-user

- **Register** creates an account; you only see your own data (loans/reserves with your `owner_id`).
- **Users tab** (navbar): Account owners can add users by email. Invited users appear as “Pending invite” until they sign up with that email; then they become “Active” and can open the dashboard and view/interact with the owner’s loans and reserves (mark paid, reverse, etc.). They cannot see other owners’ data.
- **Sign out** is in the sidebar (hover to reveal).

## Data

- **Loans**: client, ref, total, installment, schedule, paid count, payment dates; tied to `owner_id`.
- **Reserves**: client, amount per deduction, installments, schedule, deduction dates; tied to `owner_id`.
- **team_members**: owner_id, email, member_id (set when invited user signs up).

All state is persisted in Supabase; there is no localStorage and no seed data.
