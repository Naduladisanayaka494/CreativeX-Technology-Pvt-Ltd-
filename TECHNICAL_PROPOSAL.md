# OmniConnect — Technical Architecture & 3-Month Production Integration Proposal

**Target System:** OmniConnect (Multi-Tenant Social Inbox & Customer Engagement Platform)  
**Assessment Reference:** `CXT-HR-TA-2026-01`  
**Prototype Stack:** React 19, TypeScript, Vite, Supabase (Auth, PostgreSQL + RLS, Realtime, Edge Functions), Meta Graph API v21.0, WhatsApp Business Cloud API  
**Production Target Stack:** React 19, TypeScript, Firebase Auth, Cloud Firestore, Cloud Functions v2 (Node.js 22), Google Cloud Secret Manager

---

## 1. System Architecture & Data Flow

OmniConnect enforces a strict separation between **User Application Identity** (authentication into the SaaS workspace) and **Business Channel Authorization** (OAuth grants to manage company Facebook Pages, Instagram Professional accounts, and WhatsApp Business phone numbers).

No Meta application secrets (`META_APP_SECRET`, `META_VERIFY_TOKEN`), encryption keys (`TOKEN_ENCRYPTION_KEY`), service credentials (`SUPABASE_SERVICE_ROLE_KEY`), or social channel access tokens are ever exposed to the browser bundle, `VITE_*` variables, `localStorage`, or client-readable PostgreSQL tables.

```mermaid
flowchart TB
    subgraph Client["React 19 + TypeScript SPA (Candidate Host)"]
        AuthUI["Application Sign-In\n(Email/Password + Continue with Facebook)"]
        WorkspaceUI["Workspace Switcher & RBAC UI"]
        ChannelUI["Direct Channel Connect Hub\n(FB OAuth / IG OAuth / WA Embedded Signup)"]
        InboxUI["Unified Social Inbox\n(24h Window Guard + Confirm Send Modal)"]
    end

    subgraph SupabaseData["Supabase Auth, PostgreSQL & Realtime (RLS Enforced)"]
        SupaAuth["Supabase Auth\n(JWT + Facebook Login Provider)"]
        PublicTables["Client-Readable Tables (RLS Scoped)\nworkspaces · workspace_members\nconnected_accounts · conversations\nmessages · webhook_events · audit_logs"]
        SecretTables["Server-Only Tables (Revoked from Client)\nchannel_credentials (AES-256-GCM)\noauth_states · oauth_pending_discoveries\nsend_operations"]
        Realtime["Supabase Realtime\n(Workspace-Scoped Broadcasts)"]
    end

    subgraph Edge["Supabase Edge Functions (Deno/TypeScript, service_role)"]
        OAuthFn["meta-oauth\n(State Issue, Code Exchange, Asset Confirm, WA Sandbox)"]
        WebhookFn["meta-webhook\n(GET Challenge, Raw-Body HMAC, Idempotent Ingest)"]
        InboxFn["inbox-actions\n(Channel Sync, 24h Check, Send Lock, Uncertain Resolution)"]
        DeletionFn["data-deletion\n(Meta signed_request Verification)"]
    end

    subgraph Meta["Meta Platform APIs (Graph API v21.0)"]
        MetaOAuth["Meta OAuth Dialog & FB JS SDK\n(Embedded Signup)"]
        GraphAPI["Facebook Page, Messenger,\nInstagram Graph & WhatsApp Cloud APIs"]
        MetaWebhook["Meta Webhook Delivery Engine"]
    end

    AuthUI -->|"User Login Only"| SupaAuth
    WorkspaceUI -->|"JWT + RLS SELECT / Audited RPC"| PublicTables
    InboxUI <-->|"Live Thread Updates"| Realtime
    Realtime -.-> PublicTables

    ChannelUI -->|"1. Start / Exchange / Confirm (JWT)"| OAuthFn
    ChannelUI -->|"2. Browser Redirect / FB.login"| MetaOAuth
    InboxUI -->|"Sync & Confirmed Send (operation_id)"| InboxFn

    OAuthFn -->|"service_role"| SecretTables
    OAuthFn -->|"Public Metadata"| PublicTables
    OAuthFn -->|"Code -> Long-Lived Token & /me/accounts"| GraphAPI

    InboxFn -->|"Decrypt Token & Lock"| SecretTables
    InboxFn -->|"Outbound Reply / Pull Sync"| GraphAPI
    InboxFn -->|"Persist Outbound Message"| PublicTables

    MetaWebhook -->|"GET Verify / POST x-hub-signature-256"| WebhookFn
    WebhookFn -->|"ingest_channel_message RPC"| PublicTables
    MetaWebhook -->|"POST signed_request"| DeletionFn
```

### Trust Boundaries
1. **Browser -> Supabase PostgREST (`anon`/`authenticated` JWT):** Read-only access to non-secret workspace tables gated by PostgreSQL Row-Level Security. All workspace mutations (workspace creation, member role assignment, conversation assignment/status updates, internal notes, saved replies) pass through the audited `SECURITY DEFINER` RPC `public.workspace_action`.
2. **Browser -> Supabase Edge Functions (`authenticated` JWT):** Edge Functions verify the caller's JWT, validate workspace membership and role against `workspace_members`, and execute privileged Graph API calls using `service_role`.
3. **Meta -> `meta-webhook` (Unauthenticated Public Endpoint, `verify_jwt = false`):** Authenticated cryptographically on every request using either timing-safe `META_VERIFY_TOKEN` comparison (`GET`) or raw-body HMAC-SHA256 `x-hub-signature-256` verification (`POST`).

---

## 2. Direct Login Sequence Flows

### 2.1 Facebook Pages & Messenger Direct OAuth Flow

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Workspace Admin / Marketing
    participant SPA as React SPA
    participant OAuthFn as Edge Function: meta-oauth
    participant DB as PostgreSQL (Server-Only Tables)
    participant Meta as Meta OAuth & Graph API v21.0

    Admin->>SPA: Click "Connect with Facebook"
    SPA->>OAuthFn: POST /meta-oauth {action:"start", workspaceId, platform:"facebook", redirectUri}
    OAuthFn->>DB: INSERT oauth_states (256-bit CSPRNG state, 10m TTL, user_id, workspace_id)
    OAuthFn-->>SPA: {authorizationUrl} (scopes: pages_show_list, pages_read_engagement, pages_manage_posts, pages_manage_messages, pages_read_user_content)
    SPA->>Meta: Browser redirect to facebook.com/v21.0/dialog/oauth
    Admin->>Meta: Approve Page permissions
    Meta-->>SPA: Redirect /oauth/callback?code=AUTH_CODE&state=STATE
    SPA->>OAuthFn: POST /meta-oauth {action:"exchange", workspaceId, state, code}
    OAuthFn->>DB: RPC consume_oauth_state(state) [atomic single-use UPDATE]
    OAuthFn->>Meta: GET /oauth/access_token (code + META_APP_SECRET)
    Meta-->>OAuthFn: Short-lived User Access Token
    OAuthFn->>Meta: GET /oauth/access_token?grant_type=fb_exchange_token
    Meta-->>OAuthFn: Long-lived User Access Token (60d)
    OAuthFn->>Meta: GET /me/accounts?fields=id,name,category,access_token,tasks,instagram_business_account
    Meta-->>OAuthFn: Managed Pages + Page Access Tokens
    OAuthFn->>DB: INSERT oauth_pending_discoveries (AES-256-GCM encrypted tokens, 15m TTL)
    OAuthFn-->>SPA: {discoveryId, candidates[]} (ZERO tokens returned)
    Admin->>SPA: Explicitly select Pages & click "Confirm & Connect"
    SPA->>OAuthFn: POST /meta-oauth {action:"confirm", discoveryId, selectedExternalIds}
    OAuthFn->>DB: Consume discovery -> UPSERT connected_accounts + AES-256-GCM channel_credentials
    OAuthFn->>Meta: POST /{page_id}/subscribed_apps (messages, messaging_postbacks, feed)
    OAuthFn-->>SPA: Connected account metadata
```

### 2.2 Instagram Professional Discovery Flow

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Workspace Admin / Marketing
    participant SPA as React SPA
    participant OAuthFn as Edge Function: meta-oauth
    participant DB as PostgreSQL
    participant Meta as Meta Graph API v21.0

    Admin->>SPA: Click "Connect with Instagram"
    SPA->>OAuthFn: POST /meta-oauth {action:"start", platform:"instagram"}
    OAuthFn->>DB: Store single-use CSRF state
    OAuthFn-->>SPA: authorizationUrl (instagram_basic, instagram_manage_comments, instagram_manage_messages, pages_show_list, pages_read_engagement)
    SPA->>Meta: Redirect to Meta OAuth Dialog
    Meta-->>SPA: /oauth/callback?code=...&state=...
    SPA->>OAuthFn: POST /meta-oauth {action:"exchange", state, code}
    OAuthFn->>DB: Atomically consume state
    OAuthFn->>Meta: Exchange code -> Long-lived token -> GET /me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}
    Meta-->>OAuthFn: Linked instagram_business_account entities
    OAuthFn->>DB: Encrypt page-backed tokens into oauth_pending_discoveries
    OAuthFn-->>SPA: Public IG candidates (username, linked Page name)
    Admin->>SPA: Confirm Instagram Professional account(s)
    SPA->>OAuthFn: POST /meta-oauth {action:"confirm", discoveryId, selectedExternalIds}
    OAuthFn->>DB: Persist connected_accounts (platform='instagram', page_id) + encrypted channel_credentials
    OAuthFn-->>SPA: Connection confirmed
```

### 2.3 WhatsApp Business Cloud API Embedded Signup & Sandbox Fallback

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Workspace Admin / Marketing
    participant SPA as React SPA + Facebook JS SDK
    participant OAuthFn as Edge Function: meta-oauth
    participant DB as PostgreSQL
    participant Meta as Meta Embedded Signup & Graph API

    Admin->>SPA: Click "Connect WhatsApp via Meta"
    SPA->>OAuthFn: POST /meta-oauth {action:"start", platform:"whatsapp", flowType:"embedded_signup"}
    OAuthFn->>DB: Store single-use state (flow_type='embedded_signup')
    OAuthFn-->>SPA: {state, appId, configId, graphVersion}
    SPA->>Meta: FB.login({config_id, response_type:"code", override_default_response_type:true})
    Meta-->>SPA: window postMessage WA_EMBEDDED_SIGNUP {event:"FINISH", data:{phone_number_id, waba_id}}
    Meta-->>SPA: FB.login callback {authResponse:{code}}
    SPA->>OAuthFn: POST /meta-oauth {action:"exchange", state, code, phoneNumberId, wabaId}
    OAuthFn->>DB: Consume state
    OAuthFn->>Meta: Exchange code (no redirect_uri) -> System User / Business token
    OAuthFn->>Meta: GET /{phone_number_id}?fields=id,display_phone_number,verified_name,quality_rating & GET /{waba_id}?fields=id,name
    OAuthFn->>DB: Store encrypted pending discovery
    OAuthFn-->>SPA: Verified WhatsApp Phone Number & WABA candidate
    Admin->>SPA: Confirm WhatsApp connection
    SPA->>OAuthFn: POST /meta-oauth {action:"confirm", discoveryId, selectedExternalIds}
    OAuthFn->>DB: Persist connected_accounts + encrypted channel_credentials

    Note over Admin,Meta: Sandbox Fallback (when Tech Provider verification is pending): Admin submits Sandbox Phone ID + WABA ID + temp token directly to POST /meta-oauth {action:"verify_whatsapp_sandbox"}, verified live against Graph API, encrypted server-side, and cleared from React state immediately.
```

### Token Lifecycle & Failure Recovery
- **Short-to-Long Exchange:** Short-lived user tokens (~1–2 hours) are immediately upgraded via `grant_type=fb_exchange_token` to 60-day long-lived tokens before fetching `/me/accounts`. Page Access Tokens derived from a long-lived user token do not expire under normal operation unless the admin revokes app permissions or changes their Facebook password.
- **WhatsApp System User Tokens:** Embedded Signup issues a Business Integration System User token that does not expire on a 60-day cycle unless revoked.
- **Failure Recovery:**
  - **Expired / Replayed State:** `consume_oauth_state` returns 0 rows; the UI displays an explicit CSRF/expiry error and prompts a clean restart.
  - **Revoked or Expired Channel Token (Graph Error 190 / Subcodes 463, 467):** Edge Functions catch Meta error code 190, avoid silent loops, surface a clear reconnection prompt in Channels, and allow seamless re-authorization that rotates the encrypted row in `channel_credentials` via `ON CONFLICT (account_id) DO UPDATE`.
  - **Missing IG Link:** If `/me/accounts` returns Pages with no `instagram_business_account`, the confirmation modal explicitly informs the user that an Instagram Professional account must be linked to a Facebook Page in Meta Business Suite.

---

## 3. PostgreSQL Schema, RLS & Secret Isolation

### 3.1 Entity Relationship Model

```mermaid
erDiagram
    workspaces ||--o{ workspace_members : "has"
    workspaces ||--o{ connected_accounts : "owns"
    connected_accounts ||--|| channel_credentials : "isolates_token"
    connected_accounts ||--o{ conversations : "receives"
    conversations ||--o{ messages : "contains"
    conversations ||--o{ conversation_notes : "has"
    conversations ||--o{ send_operations : "locks"
    workspaces ||--o{ webhook_events : "logs"
    workspaces ||--o{ saved_replies : "stores"
    workspaces ||--o{ audit_logs : "audits"
    workspaces ||--o{ oauth_states : "issues"
    workspaces ||--o{ oauth_pending_discoveries : "stages"

    workspaces {
        uuid id PK
        text name
        text slug UK
        uuid owner_id FK
    }
    workspace_members {
        uuid workspace_id PK,FK
        uuid user_id PK,FK
        text role
    }
    connected_accounts {
        uuid id PK
        uuid workspace_id FK
        text platform
        text external_account_id
        text connection_mode
        text status
    }
    channel_credentials {
        uuid id PK
        uuid account_id UK,FK
        text encrypted_access_token
        text encryption_iv
        int encryption_version
    }
    conversations {
        uuid id PK
        uuid account_id FK
        text channel_type
        text external_thread_id
        uuid assigned_to FK
        timestamptz last_inbound_at
        boolean uncertain_send
    }
    messages {
        uuid id PK
        uuid account_id FK
        uuid conversation_id FK
        text external_message_id
        text direction
        text delivery_status
        uuid operation_id
    }
    send_operations {
        uuid operation_id PK
        uuid conversation_id FK
        text status
    }
```

### 3.2 Row-Level Security Policy Matrix

RLS is enabled on **all 13 tables**, and default PostgreSQL privileges are stripped (`REVOKE ALL ... FROM public, anon, authenticated`). Client sessions receive `SELECT` only on non-secret tables; all client mutations flow through `public.workspace_action` (which enforces RBAC + writes `audit_logs`) or Edge Functions.

| Table | `anon` | `admin` | `marketing` | `support_agent` | `analyst` | `service_role` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `workspaces` | Denied | SELECT own | SELECT own | SELECT own | SELECT own | Full |
| `workspace_members` | Denied | SELECT own | SELECT own | SELECT own | SELECT own | Full |
| `connected_accounts` | Denied | SELECT own (OAuth via Edge) | SELECT own (OAuth via Edge) | SELECT own (sync only) | SELECT own (read-only) | Full |
| `channel_credentials` | **Blocked** | **Blocked** | **Blocked** | **Blocked** | **Blocked** | Full |
| `oauth_states` | **Blocked** | **Blocked** | **Blocked** | **Blocked** | **Blocked** | Full |
| `oauth_pending_discoveries` | **Blocked** | **Blocked** | **Blocked** | **Blocked** | **Blocked** | Full |
| `send_operations` | **Blocked** | **Blocked** | **Blocked** | **Blocked** | **Blocked** | Full |
| `conversations` | Denied | All workspace rows + assign | All workspace rows + assign | `assigned_to = auth.uid()` only | All workspace rows (read-only) | Full |
| `messages` | Denied | All workspace rows | All workspace rows | Assigned threads only | All workspace rows (read-only) | Full |
| `conversation_notes` | Denied | Read + write | Read + write | Assigned threads only | Read-only | Full |
| `saved_replies` | Denied | Read + manage | Read + manage | Read-only | Read-only | Full |
| `webhook_events` | Denied | SELECT own | **Blocked** | **Blocked** | SELECT own | Full |
| `audit_logs` | Denied | SELECT own | **Blocked** | **Blocked** | **Blocked** | Full |

### 3.3 Secret Storage Design
- **Defense in Depth:** `channel_credentials` is doubly protected:
  1. **Privilege & RLS Boundary:** `REVOKE ALL` from `public`, `anon`, and `authenticated` plus `ENABLE ROW LEVEL SECURITY` with zero client policies ensures PostgREST and direct SQL queries from user JWTs always fail with permission denied.
  2. **Application-Layer Encryption at Rest:** Access tokens are encrypted inside Edge Functions before insertion using **AES-256-GCM** with a unique 96-bit random IV per record (`encryption_iv`) and a server-only 256-bit key (`TOKEN_ENCRYPTION_KEY`) managed via `supabase secrets`. Even a compromised database snapshot does not expose plaintext Meta tokens.
  3. **Zero-Token Discovery Staging:** During OAuth Page/IG selection, discovered Page tokens are encrypted into `oauth_pending_discoveries` (15-minute TTL) so the confirmation UI only ever receives asset names and IDs.

---

## 4. Webhook Security, Idempotency & Reply Safety

### 4.1 Raw-Body HMAC-SHA256 Validation
- **GET Challenge Verification:** `meta-webhook` verifies `hub.mode === 'subscribe'` and compares `hub.verify_token` against `META_VERIFY_TOKEN` using `timingSafeStringEqual` before returning `hub.challenge` as `text/plain`.
- **POST Signature Verification:** Before calling `JSON.parse`, `meta-webhook` reads the exact unparsed byte stream via `new Uint8Array(await req.arrayBuffer())`. It computes HMAC-SHA256 using `META_APP_SECRET` via Web Crypto (`crypto.subtle`) and compares the raw 32-byte digest against `x-hub-signature-256` (`sha256=<hex>`) using constant-time bitwise XOR accumulation (`timingSafeEqual`). Any whitespace or payload mutation fails verification, logs a rejected entry in `webhook_events`, and returns HTTP `401`.

### 4.2 Duplicate Event Prevention & Concurrent Ingestion
- **Database Constraint:** `messages` enforces `UNIQUE (account_id, external_message_id)`.
- **Atomic RPC (`ingest_channel_message`):** Acquires a per-thread transaction-scoped advisory lock (`pg_advisory_xact_lock(hashtextextended(account_id || ':' || external_thread_id, 0))`), checks for an existing `(account_id, external_message_id)`, and returns `inserted = false` immediately on duplicate Meta retries without incrementing `unread_count` or overwriting agent workflow metadata (`assigned_to`, `priority`, `status`).

### 4.3 24-Hour Customer Service Window Enforcement
- Direct message channels (`messenger_dm`, `instagram_dm`, `whatsapp_dm`) track `conversations.last_inbound_at`.
- Both the UI (`src/lib/reply-policy.ts`) and the Edge Function (`supabase/functions/_shared/policy.ts`) evaluate `now - last_inbound_at < 24h` **before** calling Meta Graph API.
- Requests outside the 24-hour window are rejected with HTTP `422` (`REPLY_WINDOW_EXPIRED`) rather than hitting Graph API errors. Public post/media comments (`page_comment`, `instagram_comment`) remain replyable outside the 24-hour DM window.

### 4.4 Explicit Confirmation, Server-Side Send Lock & Ambiguous 5xx / Timeout Handling
1. **Explicit User Confirmation:** Clicking "Review & Send" generates a client-side UUID v4 `operation_id` and opens a confirmation modal displaying destination channel, recipient, 24h window status, message preview, and the `operation_id`. The Edge Function requires `confirmed === true` and a valid UUID `operation_id`.
2. **Idempotent Replay:** If the client retries the exact same `operation_id` (e.g., dropped client connection), `inbox-actions` queries `send_operations` by `operation_id` and returns the stored status without invoking Meta Graph API again.
3. **Single Active Send Lock:** A partial unique index `idx_one_active_send_per_conversation ON send_operations(workspace_id, conversation_id) WHERE status IN ('sending', 'uncertain')` guarantees at most one in-flight or unresolved send per conversation.
4. **Ambiguous 5xx / Timeout Disposition (`uncertain`):** Outbound calls use a strict 12-second `AbortController` timeout. Deterministic `4xx` rejections (400, 401, 403, 404) mark the operation `failed` and release the lock so the agent can fix and retry. Timeouts, network errors, `408`, `429`, and `5xx` responses may have already been accepted by Meta; therefore the Edge Function marks `send_operations.status = 'uncertain'`, sets `conversations.uncertain_send = true`, records an `uncertain` outbound message bubble, and **keeps the conversation locked** so auto-retries cannot double-message the customer. An agent resolves the lock explicitly after checking the native channel (`resolve_uncertain`).

---

## 5. Meta App Review & Production Readiness Plan

### 5.1 Required Permissions & Screencast Verification
| Channel | Permissions to Request in Meta App Review | Reviewer Evidence Required |
| :--- | :--- | :--- |
| **Facebook Pages & Messenger** | `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `pages_manage_messages`, `pages_read_user_content` | End-to-end screen recording showing workspace admin clicking "Connect with Facebook", selecting a Page, viewing incoming comment/DM, and sending a confirmed reply. |
| **Instagram Professional** | `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages` | Recording showing linked IG Business account discovery, comment/DM ingestion, and 24-hour window compliant reply. |
| **WhatsApp Business Cloud API** | `whatsapp_business_management`, `whatsapp_business_messaging` | Embedded Signup onboarding recording + live webhook message receipt and outbound reply within the 24h window. |

### 5.2 Business Verification & Tech Provider / Embedded Signup Onboarding
1. **Meta Business Portfolio Verification:** Submit Creativex Media (Pvt) Ltd legal incorporation documents, business address/phone verification, and domain verification for the production app domain.
2. **Tech Provider Onboarding:** Enroll the production Meta App as a **WhatsApp Tech Provider** inside Meta App Dashboard -> WhatsApp -> Quickstart / Partner Onboarding, create a **Facebook Login for Business Configuration (`config_id`)** scoped to `whatsapp_business_management` and `whatsapp_business_messaging`, and enable session info version 3 (`WA_EMBEDDED_SIGNUP`).
3. **Production Compliance Endpoints:**
   - **Data Deletion Callback URL:** Deployed at `/functions/v1/data-deletion` (validates `signed_request` HMAC-SHA256 using `META_APP_SECRET`, anonymizes user references, and returns `{ url, confirmation_code }`).
   - **Privacy Policy & Terms URLs:** Public HTTPS pages documenting workspace data retention, Meta API data usage (no resale/training), and revocation steps.
   - **Webhook Subscriptions & Security:** Configure App-level webhooks for `page` (`messages`, `messaging_postbacks`, `feed`), `instagram` (`messages`, `comments`), and `whatsapp_business_account` (`messages`), verify TLS 1.2+, rotate `META_VERIFY_TOKEN` per environment, and enable alerting on invalid signature spikes.

---

## 6. 3-Month Production Integration Proposal (Firebase Stack)

Creativex's production **OmniConnect** codebase runs on **React 19, TypeScript, Firebase Auth, Cloud Firestore, Cloud Functions v2 (Node.js 22), and Google Cloud Secret Manager**. Because the prototype isolates all provider logic, crypto primitives, reply policy checks, and webhook normalization inside framework-agnostic TypeScript modules (`_shared/crypto.ts`, `_shared/policy.ts`, `_shared/webhook-parser.ts`, `_shared/meta.ts`), porting to Firebase requires **zero rewrite of core business or Meta protocol logic**.

### 6.1 Component Mapping (Supabase Prototype -> Firebase Production)

| Capability | Supabase Prototype | Creativex Production (Firebase / GCP) |
| :--- | :--- | :--- |
| **App Authentication** | Supabase Auth (Email/Password + Facebook OAuth) | **Firebase Auth** (Email/Password + FacebookAuthProvider) + custom claims (`workspaces: { [wid]: role }`) or membership lookup |
| **Multi-Tenant Data Store** | PostgreSQL (`workspaces`, `conversations`, `messages`) | **Cloud Firestore** (`/workspaces/{wid}/...` subcollections with composite indexes) |
| **Tenant & Role Isolation** | PostgreSQL RLS policies | **Firestore Security Rules** verifying `request.auth.uid` against `/workspaces/{wid}/members/{uid}` + denying all client reads/writes on `/credentials` and `/oauthStates` |
| **Token & Secret Storage** | `channel_credentials` (AES-256-GCM) + `supabase secrets` | **Google Cloud Secret Manager** for `META_APP_SECRET`, `META_VERIFY_TOKEN`, and KMS KEK; per-channel tokens stored via **Cloud KMS envelope encryption** in locked Firestore collection `/workspaces/{wid}/private_credentials/{accountId}` (or Secret Manager per enterprise tenant) |
| **OAuth & Outbound Sends** | Supabase Edge Functions (`meta-oauth`, `inbox-actions`) | **Cloud Functions v2 (`onCall`, Node.js 22)** with App Check enforcement and `secrets: [META_APP_SECRET, TOKEN_KMS_KEY]` |
| **Meta Webhooks** | `meta-webhook` Edge Function (`arrayBuffer()`) | **Cloud Functions v2 (`onRequest`, Node.js 22)** verifying `x-hub-signature-256` against **`req.rawBody`** (Buffer) before accessing `req.body` |
| **Idempotency & Send Lock** | `UNIQUE (account_id, external_message_id)` + partial unique index | Deterministic Firestore document IDs (`messages/{accountId}_{externalMessageId}`) via `tx.create()` + Firestore Transaction lock doc (`sendLocks/{conversationId}`) |
| **Automated Testing & CI** | Vitest + PGlite + GitHub Actions | **Vitest + Firebase Emulator Suite** (`@firebase/rules-unit-testing` for Security Rules + Functions emulator integration tests) + GitHub Actions |

### 6.2 12-Week Delivery Roadmap (3-Month Contract)

#### Month 1 (Weeks 1–4): Architecture Hardening, Security Baseline & Core Meta Direct Login Port
- **Week 1 — Codebase Audit & Security Foundation:** Audit existing Firestore schema, Security Rules, and Cloud Functions v2 setup; migrate all Meta/YouTube secrets into **Google Cloud Secret Manager**; implement Firestore Security Rules enforcing all 4 RBAC roles (`admin`, `marketing`, `support_agent`, `analyst`) and completely locking credential collections; add `@firebase/rules-unit-testing` suite in Firebase Emulator Suite.
- **Week 2 — OAuth 2.0 + PKCE & Direct Channel Flows:** Port `meta-oauth` into Cloud Functions v2 (`onCall`) with single-use Firestore `oauthStates` (TTL policy enabled), short-to-long token exchange, `/me/accounts` + `instagram_business_account` discovery, zero-token confirmation UI, and YouTube Data API v3 OAuth 2.0 + PKCE refresh token rotation.
- **Week 3 — WhatsApp Embedded Signup & Live Webhook Ingestion:** Port `meta-webhook` to Cloud Functions v2 `onRequest` validating `req.rawBody` HMAC-SHA256; implement deterministic Firestore `tx.create()` deduplication for FB, IG, and WhatsApp events; wire Meta Data Deletion Callback URL.
- **Week 4 — Outbound Send Safety Engine:** Port 24-hour reply window enforcement, explicit UI confirmation modal, and transactional `sendOperations` / `sendLocks` into Cloud Functions v2 with `uncertain` timeout/5xx protection and audit logging.

#### Month 2 (Weeks 5–8): Live Channel Integrations, Media Handling & Meta App Review
- **Week 5 — Facebook & Instagram Full Feature Parity:** Support rich attachments (images/video signed URLs via Firebase Storage), threaded Page/IG comment replies, comment moderation (hide/delete), and cursor-based historical backfill.
- **Week 6 — WhatsApp Business Cloud API Production Capabilities:** Support WhatsApp media proxy downloads (authenticated Graph API media fetch -> private Cloud Storage bucket), approved WhatsApp Message Templates for reopening expired >24h conversations, and delivery receipt (`sent`/`delivered`/`read`) status sync.
- **Week 7 — YouTube Data API v3 Integration & Quota Optimization:** Implement YouTube comment thread sync (`commentThreads.list`) and reply (`comments.insert`) with ETag caching, Cloud Scheduler adaptive polling, and strict quota budgeting.
- **Week 8 — Meta App Review & Tech Provider Submission:** Prepare screencasts, test user credentials, privacy policy/data deletion verification, and submit Facebook, Instagram, and WhatsApp permissions for Meta App Review; address reviewer feedback rapidly.

#### Month 3 (Weeks 9–12): Reliability, Performance, CI/CD & Production Launch
- **Week 9 — Reliability, Dead-Letter Queues & Backpressure:** Move heavy webhook post-processing and media mirroring behind **Cloud Tasks** queues with exponential backoff and dead-letter alerting so Meta webhooks always acknowledge in `< 500ms`.
- **Week 10 — Automated Test Coverage & CI/CD Pipeline:** Configure GitHub Actions with Vitest unit tests, Firebase Emulator Suite rules/functions integration tests, secret-leak scanning, staging preview deploys, and gated production deployments.
- **Week 11 — Security Penetration Check & Load Testing:** Run multi-tenant isolation tests, webhook replay/forgery tests, concurrent send race-condition load tests, and Cloud Monitoring / Error Reporting dashboards with SLA alerts.
- **Week 12 — Production Launch, Runbooks & Handover:** Execute staged tenant onboarding (canary -> GA), finalize operational runbooks (token rotation, Meta API version upgrades, incident response), and conduct full engineering handover with Founder and Head of Engineering.
