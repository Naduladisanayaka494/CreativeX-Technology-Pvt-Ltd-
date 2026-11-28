# OmniConnect — Multi-Tenant Social Inbox

OmniConnect is a multi-tenant social inbox and customer engagement platform unifying **Facebook Pages & Messenger**, **Instagram Professional**, and **WhatsApp Business Cloud API** on **React 19 + TypeScript + Vite** backed by **Supabase (Auth, PostgreSQL with strict Row-Level Security, Realtime, and Edge Functions)**.

See [TECHNICAL_PROPOSAL.md](./TECHNICAL_PROPOSAL.md) for the complete architecture diagrams, OAuth/Embedded Signup sequences, PostgreSQL RLS security matrix, Meta App Review readiness plan, and 3-month Firebase production migration roadmap.

## Key Capabilities

- **Application Identity vs. Channel OAuth Separation:** Users sign into OmniConnect via Supabase Auth (Email/Password or direct **"Continue with Facebook"**) and join/create an isolated workspace (`workspaces`, `workspace_members`) before authorizing company social channels.
- **Direct One-Click Channel Authorizations:**
  - **Facebook Pages & Messenger:** Meta OAuth 2.0 (`dialog/oauth`) with `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `pages_manage_messages`, `pages_read_user_content`; server-side short-to-long token exchange, `/me/accounts` discovery, explicit Page confirmation modal, and Page comment / Messenger sync & replies.
  - **Instagram Professional:** Meta OAuth with `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages`; discovers linked `instagram_business_account` entities via managed Facebook Pages, confirms ownership, and ingests IG comments & Direct messages.
  - **WhatsApp Business Cloud API:** Official Meta Embedded Signup via Facebook JS SDK (`FB.login` with `config_id`, `response_type: 'code'`, `WA_EMBEDDED_SIGNUP` session info capture) plus a clearly labeled **Meta Sandbox Test Number Verification Fallback** validated live against Graph API so end-to-end messaging can be tested in Development Mode.
- **Zero Client-Side Secrets:** `META_APP_SECRET`, `META_VERIFY_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`, `TOKEN_ENCRYPTION_KEY`, and all channel tokens exist exclusively inside Supabase Edge Functions and the locked `channel_credentials` table (AES-256-GCM encrypted, `REVOKE ALL` from `anon`/`authenticated`).
- **Webhook Verification & Idempotency:** `meta-webhook` supports Meta's `GET` challenge verification and `POST` raw unparsed body `x-hub-signature-256` HMAC-SHA256 verification using constant-time comparison, paired with `UNIQUE (account_id, external_message_id)` and advisory-locked atomic ingestion.
- **Outbound Send Safety & 24-Hour Window:** Enforces Meta's 24-hour customer service reply window on direct messages prior to calling Graph API, requires an explicit confirmation dialog with a client-generated UUID `operation_id`, and marks timeouts / `5xx` responses as `uncertain` with a server-side lock to prevent duplicate sends.

## Repository Layout

```text
├── src/
│   ├── components/
│   │   ├── AuthScreen.tsx            # Email/Password + Continue with Facebook (Supabase Auth)
│   │   ├── WorkspaceGate.tsx         # Multi-tenant workspace onboarding
│   │   ├── ChannelsView.tsx          # Direct FB/IG/WA connect buttons, confirm modal, WA sandbox fallback
│   │   ├── InboxView.tsx             # Unified inbox, 24h window guard, confirm send modal, uncertain resolver
│   │   ├── TeamSettingsView.tsx      # Workspace settings, RBAC members, permission matrix, saved replies
│   │   └── SecurityWebhookView.tsx   # Callback URLs, verified webhook logs, audit logs
│   ├── context/                      # AuthContext & WorkspaceContext (Realtime + RLS)
│   ├── lib/                          # Supabase client, Edge Function API client, Meta JS SDK, 24h policy
│   └── types/                        # Domain TypeScript interfaces
├── supabase/
│   ├── migrations/                   # Normalized multi-tenant schema, strict RLS, atomic RPCs, Realtime
│   └── functions/
│       ├── _shared/                  # Web Crypto HMAC/AES-GCM, reply policy, webhook parser, Meta Graph client
│       ├── meta-oauth/               # Single-use CSRF state, code exchange, discovery confirm, WA sandbox
│       ├── meta-webhook/             # GET challenge & POST raw-body HMAC webhook ingestion
│       ├── inbox-actions/            # Channel sync, 24h-guarded idempotent send, uncertain lock resolver
│       └── data-deletion/            # Meta signed_request Data Deletion Callback URL
├── tests/                            # PGlite PostgreSQL RLS, HMAC webhook, 24h policy, secret-hygiene suites
├── TECHNICAL_PROPOSAL.md             # Full 6-section architecture & Firebase migration document
└── .github/workflows/ci.yml          # Automated typecheck, tests, and production build
```

## Local Development & Verification

### Prerequisites
- Node.js 22+ and npm 10+
- A Supabase project (free tier works)
- A Meta Developer App in Development/Sandbox Mode

### 1. Install dependencies & configure frontend env
```bash
npm ci
cp .env.example .env.local
```

Populate `.env.local` with **public values only**:
```env
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-anon-key>
VITE_META_APP_ID=<your-meta-app-id>
VITE_META_GRAPH_VERSION=v21.0
VITE_META_WA_EMBEDDED_CONFIG_ID=<your-whatsapp-embedded-signup-config-id>
VITE_APP_URL=http://localhost:5173
```

### 2. Run local checks & test suite (no external database required)
```bash
npm run verify
```
`npm run verify` executes:
1. `npm run typecheck` — Strict TypeScript compiler checks (`tsc --noEmit`)
2. `npm test` — Vitest suite running real PostgreSQL RLS verification via `@electric-sql/pglite`, raw-body HMAC-SHA256 signature tests, webhook payload normalization, 24h reply window / uncertain-send tests, and frontend secret-hygiene scans
3. `npm run build` — Production Vite bundle

### 3. Start local dev server
```bash
npm run dev
```

## Supabase Deployment Guide

1. **Apply PostgreSQL migrations** (via Supabase CLI or SQL Editor):
   ```bash
   supabase link --project-ref <your-project-ref>
   supabase db push
   ```
2. **Enable Facebook Provider in Supabase Auth** (for "Continue with Facebook" application sign-in):
   - In Supabase Dashboard -> Authentication -> Providers -> Facebook, enter your Meta App ID and Meta App Secret, and add the Supabase callback URL (`https://<project-ref>.supabase.co/auth/v1/callback`) to your Meta App's Valid OAuth Redirect URIs.
3. **Configure Server-Only Edge Function Secrets** (never place these in `.env.local`):
   ```bash
   supabase secrets set \
     META_APP_ID="<meta-app-id>" \
     META_APP_SECRET="<meta-app-secret>" \
     META_VERIFY_TOKEN="<random-webhook-verify-token>" \
     META_GRAPH_VERSION="v21.0" \
     META_WA_EMBEDDED_CONFIG_ID="<embedded-signup-config-id>" \
     TOKEN_ENCRYPTION_KEY="<32-byte-random-base64-secret>" \
     APP_URL="https://<your-hosted-frontend-domain>"
   ```
4. **Deploy Edge Functions:**
   ```bash
   supabase functions deploy meta-oauth
   supabase functions deploy inbox-actions
   supabase functions deploy meta-webhook --no-verify-jwt
   supabase functions deploy data-deletion --no-verify-jwt
   ```
5. **Configure Meta Developer App Webhooks & Redirect URIs:**
   - Valid OAuth Redirect URI: `https://<your-hosted-frontend-domain>/oauth/callback`
   - Webhook Callback URL: `https://<project-ref>.supabase.co/functions/v1/meta-webhook`
   - Webhook Verify Token: matches `META_VERIFY_TOKEN` secret
   - Data Deletion Callback URL: `https://<project-ref>.supabase.co/functions/v1/data-deletion`

## Frontend Hosting

Deploy the repository directly to **Vercel**, **Netlify**, or **Cloudflare Pages**:
- Build command: `npm run build`
- Output directory: `dist`
- SPA rewrites for `/oauth/callback` are preconfigured via `vercel.json` and `public/_redirects`.
- Add only the public `VITE_*` environment variables from `.env.example`.

## Reviewer Sign-In & Verification Flow

1. Open the hosted URL in an incognito browser window.
2. Sign in using the provided reviewer email/password account or click **"Continue with Facebook"**.
3. Verify workspace isolation on the top bar (workspace selector + role badge) and inspect **Team & RBAC**.
4. Open **Channels** to test:
   - **"Connect with Facebook"** (Meta OAuth 2.0 + Page confirmation modal)
   - **"Connect with Instagram"** (linked Instagram Professional discovery)
   - **"Connect WhatsApp via Meta"** (Embedded Signup) or the clearly labeled **Meta Sandbox Test Number Verification Fallback**
5. Open **Inbox** to inspect ingested threads, 24-hour customer service window countdown pills, explicit send confirmation modal with UUID `operation_id`, and uncertain-send resolution safeguards.
6. Open **Webhooks & Security** to inspect verified HMAC-SHA256 `webhook_events` and admin `audit_logs`.
