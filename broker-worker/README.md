# Broker website worker

Looks up loads on broker websites (for example app.traffix.com) while a batch is reviewed. The app saves each broker's
website login on the **Brokers** tab; this program does the browsing.

## One-time setup (in this order)

1. Run `supabase/migrations/20261218170000_broker_web_lookup.sql` in Supabase (SQL editor).
2. Add the function secret `BROKER_WORKER_TOKEN` (any 32+ random characters) next to the existing `PORTAL_CRED_KEY`:
   `supabase secrets set BROKER_WORKER_TOKEN=...`
3. Deploy the function: `supabase functions deploy broker-web`.
4. On the PC or server that stays on, in this folder:
   ```
   npm install
   npm run setup
   ```
5. Start it (PowerShell):
   ```
   $env:BROKER_WEB_URL = "https://<project-ref>.supabase.co/functions/v1/broker-web"
   $env:BROKER_WORKER_TOKEN = "<the same token>"
   $env:ANTHROPIC_API_KEY = "<an Anthropic key>"
   npm start
   ```
   Set `HEADLESS=0` to watch the browser, `WORKER_MODEL` to change the model, `MAX_STEPS` to change the 25-step limit.

## What it does and does not do

- Reads only. It never clicks anything that pays, accepts, sends, saves, books, disputes or deletes.
- Stays on the broker's own site. A login that moves to another site (single sign-on) is refused.
- The AI never sees the password; this program types it.
- A verification code, CAPTCHA or other check stops the lookup with "needs a person". It is never bypassed.
- The first real run on a broker site should be done by a person watching (`HEADLESS=0`).
