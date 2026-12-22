# Backend

The backend API is being built with Python and FastAPI, using MySQL as described in
[`frontend/architecture.md`](../frontend/architecture.md). It is designed to
implement the contract in [`frontend/docs/backend-handoff.md`](../frontend/docs/backend-handoff.md).

## Local setup

From this directory, install the package and test dependencies:

```sh
python -m pip install -e ".[test]"
```

Configure local values in `backend/.env`. Paystack is the selected payment
provider; set `FLINGRA_PAYMENT_PROVIDER=paystack` and
`FLINGRA_PAYSTACK_SECRET_KEY` there. Wallet top-ups use Paystack-hosted
checkout, server-side transaction verification, and signed webhooks with
idempotent settlement. Keep the populated `.env` local and uncommitted.

Configure MySQL either with `FLINGRA_DATABASE_URL` (SQLAlchemy URL) or with
these separate fields in `backend/.env`:

- `FLINGRA_DB_HOST`, `FLINGRA_DB_PORT`, `FLINGRA_DB_NAME`
- `FLINGRA_DB_USER`, `FLINGRA_DB_PASSWORD`
- `FLINGRA_DB_SSL_MODE` (use `REQUIRED` for encrypted Aiven connections)
- `FLINGRA_DB_SSL_CA` (optional CA certificate path; when provided, the
  certificate and server identity are verified)

The separate fields avoid URL-encoding issues in passwords. Keep `.env`
uncommitted and do not share database credentials. For production, prefer
`VERIFY_IDENTITY` with the CA certificate downloaded from your database
provider. `REQUIRED` without a CA encrypts traffic but does not authenticate
the server certificate.

Optional settings include:

- `FLINGRA_MIGRATION_DATABASE_URL` — optional database URL for the migration
  runner only. It can use a migration role with DDL permissions while
  runtime `FLINGRA_DATABASE_URL` or `FLINGRA_DB_*` settings remain more
  restricted.
- `FLINGRA_ALLOWED_ORIGINS` — JSON list of trusted frontend origins.
- `FLINGRA_ADMIN_ALLOWED_ORIGINS` — optional narrower JSON list accepted by
  admin login and admin CSRF checks; include those origins in
  `FLINGRA_ALLOWED_ORIGINS` as well when the admin UI is cross-origin.
- `FLINGRA_REQUIRE_ORIGIN_ALLOWLIST` — set to `true` in production to reject
  browser authentication and admin requests without an explicitly allowed
  `Origin`. Requires `FLINGRA_ALLOWED_ORIGINS`.
- `FLINGRA_TRUSTED_PROXY_CIDRS` — JSON list of reverse-proxy IP ranges whose
  `X-Forwarded-For` chain may be trusted for rate-limit client identification.
  Configure only proxies that strip or append forwarding headers correctly.
- `FLINGRA_SESSION_COOKIE_SECURE` — keep enabled outside local HTTP development.
- `FLINGRA_SESSION_TTL_HOURS` — session lifetime.
- `FLINGRA_RATE_LIMIT_REDIS_URL` — Redis URL used by shared auth-abuse limits
  and realtime WebSocket notifications.
- `FLINGRA_RATE_LIMITING_ENABLED` — leave enabled outside isolated tests.
- `FLINGRA_DEMO_PROFILES_ENABLED` — default `false`; enable only on a private
  environment to make explicitly tagged synthetic Discover profiles visible.
- `FLINGRA_MAX_REQUEST_BYTES` — maximum API request body (defaults to 1 MiB).
- `FLINGRA_GOOGLE_CLIENT_ID` — Google OAuth Web client ID used to verify
  Google Identity Services ID tokens. Add the frontend origin to this OAuth
  client's Authorized JavaScript origins in Google Cloud Console.
- `FLINGRA_OPENCAGE_API_KEY` — optional server-side OpenCage key for reverse
  geocoding. Location search uses OpenStreetMap Nominatim with Photon fallback;
  reverse geocoding falls back to Nominatim when OpenCage is unavailable.
- `FLINGRA_NOMINATIM_USER_AGENT` — optional identifying User-Agent for requests
  to the public Nominatim service. Set a real app name and contact URL or email
  for production. Location lookup is explicitly user-triggered (not
  autocomplete); the public service permits at most one request per second per
  application. The in-process limiter does not coordinate workers or replicas,
  so keep one API process total while using this public endpoint; use a shared
  limiter or another geocoder before scaling out. The frontend displays
  OpenStreetMap attribution for location data.
- `FLINGRA_DOJAH_ENVIRONMENT` — `sandbox` (default) or `production`.
- `FLINGRA_DOJAH_APP_ID`, `FLINGRA_DOJAH_SECRET_KEY`, and
  `FLINGRA_DOJAH_WEBHOOK_SECRET` — server-only Dojah EasyOnboard credentials.
  The integration is enabled only when all three and Cloudinary private media
  storage are configured. Add a Dojah `kyc_widget` webhook pointing to
  `https://<api-host>/webhooks/dojah`, and configure the webhook-specific
  secret. Webhook signatures are checked over the exact raw request body using
  HMAC-SHA256.
- Dojah starts on this backend and returns the hosted identity URL; the
  browser never receives API credentials. Supported hosted checks are NIN and
  BVN. Voter's-card uploads continue through Flingra's manual review.
  Completed results are approved only when government-data/selfie checks pass
  and the returned date of birth and gender match the Flingra account. Other
  outcomes remain blocked and are rejected or left pending according to the
  provider status.
- Configure Cloudinary private media storage before enabling Dojah. Available
  ID-front, ID-back, and selfie files are downloaded from Dojah's short-lived
  URLs and saved as private Flingra media objects; the SQL database stores
  their media references, verification status, and consent timestamp, not the
  image bytes or raw webhook payload. Do not log provider responses or signed
  file URLs. The account-deletion worker removes retained Dojah identity
  images and clears their provider/session references; Dojah-side retention is
  governed separately by Dojah's policy.

After setting the database credentials, apply the schema update from the
backend directory:

```sh
python -m app.migrate
```
- `FLINGRA_PAYMENT_PROVIDER` — currently `paystack`.
- `FLINGRA_PAYSTACK_SECRET_KEY` — Paystack secret key. Keep it server-side;
  Paystack webhook signatures are verified using this key.
- `FLINGRA_TERMII_API_KEY` and `FLINGRA_TERMII_SENDER_ID` — Termii SMS
  credentials used to deliver safety check-ins to emergency contacts.
- `FLINGRA_AGORA_APP_ID` and `FLINGRA_AGORA_APP_CERTIFICATE` — Agora RTC
  project credentials. Keep the certificate server-side; enable the primary
  certificate in Agora Console before issuing AccessToken2 RTC tokens.
- `FLINGRA_BREVO_API_KEY` — secret API key for Brevo transactional email.
- `FLINGRA_BREVO_SENDER_EMAIL` — a verified sender address in Brevo.
- `FLINGRA_BREVO_SENDER_NAME` — optional sender display name.
- `FLINGRA_FRONTEND_URL` — frontend base URL used to construct password-reset links.
- `FLINGRA_TERMS_VERSION` and `FLINGRA_PRIVACY_VERSION` — accepted document versions.
- `FLINGRA_CLOUDINARY_CLOUD_NAME`, `FLINGRA_CLOUDINARY_API_KEY`, and
  `FLINGRA_CLOUDINARY_API_SECRET` — Cloudinary credentials. Keep the API secret
  private and configure all three before enabling media uploads.
- `FLINGRA_MEDIA_UPLOAD_MAX_BYTES` — maximum size of each uploaded image
  (default 10 MiB).

Configure Redis before exposing auth routes, for example with
`FLINGRA_RATE_LIMIT_REDIS_URL=redis://localhost:6379/0`. Sensitive auth routes
fail closed with `503` if Redis is missing or unavailable; `/health/ready`
also reports the service as unavailable. Do not disable rate limiting in a
deployed environment. When running behind a reverse proxy, configure Uvicorn's
`--proxy-headers` and `--forwarded-allow-ips` only for the actual proxy addresses
so clients cannot spoof the IP used by rate limits.

Realtime updates are stored in MySQL and signaled to connected WebSocket
clients through Redis Pub/Sub. The frontend uses a short-lived, single-use
WebSocket ticket; keep Redis configured on the API service. If Redis is
temporarily unavailable, WebSocket clients fall back to slower database
polling.

The API automatically applies pending SQL migrations during startup when the
MySQL database is reachable. Applied filenames are recorded in
`schema_migrations`, and a MySQL advisory lock prevents app workers from
applying the same migration concurrently. A migration waits up to five minutes
for another runner to release the lock; a timeout means a migration may still
be running. If migration setup fails, the API still starts for liveness checks,
but `/health/ready` returns `503`.

For production, configure `FLINGRA_MIGRATION_DATABASE_URL` with a dedicated
database account that has the required DDL permissions. The app uses that
connection only while applying migrations; regular requests continue using
`FLINGRA_DATABASE_URL` or the `FLINGRA_DB_*` settings. Without a separate
migration URL, startup uses the runtime database account, which must then have
DDL permissions.

You can also apply migrations explicitly after configuring the database:

```sh
python -m app.migrate
```

The migration account needs permission to create the migration-history table,
create and alter application tables, add indexes/foreign keys, and create
triggers for the append-only audit log. If your
database provider does not grant these privileges to the application user, set
`FLINGRA_MIGRATION_DATABASE_URL` to a separate migration/admin connection or
have the database administrator apply the SQL migrations. Do not grant the
runtime account broad DDL privileges just to make the application start.


The migration runner applies the existing account/session migrations, the
forward migration aligning account identifiers, genders, and profiles with the
frontend contract, the migration removing facial-verification data, the media
metadata, admin/audit, and Google-account-link migrations, and the newer
safety, chat, content, session-device, subscription-catalog, wallet-ledger,
Paystack wallet-payment, safety-check-in delivery, payout, meetup-payment, and
referral migrations, plus call billing, video unlock, livestream interactions,
realtime event storage, and the per-minute call-credit/video-expiry update. It
records applied migration filenames in `schema_migrations`.
For a database containing the legacy tables but no migration history, it marks
the four existing migrations as the baseline, then applies the remaining
migrations in order.
Review and back up a non-disposable database before applying schema changes.

Run the API with:

```sh
python -m uvicorn app.main:app --reload
```

### Run with Docker Compose

Docker Compose runs the API, background worker, and Redis. MySQL remains the
database configured in `backend/.env`; copy your existing local settings there
before starting:

```sh
docker compose up --build api worker
```

The API is available at `http://localhost:8000`. Compose points the API at its
Redis service for rate limiting. If MySQL is running on the host machine rather
than a remote provider, set `FLINGRA_DB_HOST=host.docker.internal` in
`backend/.env` instead of `localhost`. Stop the services with
`docker compose down`.

`GET /health/live` checks that the process is running. `GET /health/ready`
checks that the database is configured, reachable, and its migrations have
completed. On startup, the Uvicorn terminal logs database connection and
migration results; the API still starts if the database is unavailable so the
process liveness endpoint remains usable.

Meetup proposal funds are reserved immediately, then returned if the proposal
is declined, cancelled, or expires after seven days. The background worker
processes expiry and must run continuously in deployed environments.

Run one background-worker cycle to process queued privacy jobs and lifecycle
cleanup:

```sh
python -m app.privacy_worker
```

In deployed environments, run it as a separate supervised service so call
billing, stale-call/stream cleanup, and pending meetup-payment reservation
expiry run continuously:

```sh
python -m app.privacy_worker --watch --interval 5
```

The worker needs the same database configuration as the API. Agora RTC channels
are not server-created or server-deleted rooms; the worker ends stale call and
stream records, and connected Flingra clients leave when they observe that
server state. Keep it running; do not run it inside each API process.

Agora's Web SDK uses short-lived AccessToken2 RTC tokens, generated only by the
backend. For live streams, enable Agora's co-host authentication for the
project so subscriber tokens genuinely restrict publishing; Agora documents
that subscriber publish restrictions require this project capability. Until
enabled, the browser's audience role is not a security boundary against a
modified client.

## Current scope

Implemented endpoints:

- `POST /auth/signup`, `/auth/login`, `/auth/verify-contact`, `/auth/resend-code`
- `GET /auth/oauth/google/config`, `POST /auth/oauth/google`
- `POST /auth/password/forgot`, `/auth/password/reset`, `/auth/logout`
- `GET /auth/session`, `POST /auth/onboarding/complete`
- `GET /profiles/me`, `PATCH /profiles/me`, `GET /profiles/{profile_id}`
- `GET /profiles` (VIP showcase), `GET /videos/nearby`, `GET /presence/{author_id}`
- `GET /discovery` — verified, approved member feed with age, interest, audience,
  distance and pagination filters, including the live-only filter
- `GET /discovery/search` — username/display-name suggestions using the same
  verification, moderation, audience, age, and block filters as discovery
- `POST /media/photos`, `POST /media/documents`, `POST /media/videos`,
  `POST /statuses`, `GET /media/{media_id}`
- `POST /media/videos?purpose=post` stores an owned private video for a post;
  the default purpose remains profile video
- `GET /posts/me`, `POST /posts`, `DELETE /posts/{post_id}`
- `GET /statuses/nearby`
- `GET/POST /safety/blocks`, `DELETE /safety/blocks/{target_id}`
- `POST /safety/reports`
- `GET/POST /safety/emergency-contacts`, `DELETE /safety/emergency-contacts/{contact_id}`
- `GET /safety/check-ins`
- `POST /safety/check-ins` — sends a Termii SMS to each saved emergency contact
  and reports only successful deliveries
- `POST /chat/threads`, `GET /chat/threads`
- `GET/POST /chat/threads/{thread_id}/messages`
- `POST /chat/attachments` — uploads private media; downloads require thread
  membership and pass block checks
- `GET /settings/sessions`, `DELETE /settings/sessions/{session_id}`
- `POST /settings/password`
- `POST /settings/data-export`, `GET /settings/data-export/{request_id}`,
  `POST /settings/account/delete` — requests are queued and processed by
  `python -m app.privacy_worker`; export results are available only to the owner
- `GET /subscriptions/plans`, `GET /subscriptions/me`
- `POST /subscriptions` — purchases VIP using an already-settled internal wallet balance
- `GET /wallet/balance`, `GET /wallet/transactions`, `POST /wallet/top-ups`
- `POST /wallet/top-ups/verify`, `POST /webhooks/paystack`
- `GET /payout/banks`, `GET/PUT /payout/bank-account`, `GET/POST /payouts`
- `GET /referrals/code`, `GET /referrals`
- `GET /live-streams`, `GET /live-streams/nearby`, `GET /live-streams/{stream_id}`
- `POST /live-streams`, `POST /live-streams/{stream_id}/token`,
  `POST /live-streams/{stream_id}/heartbeat`, `DELETE /live-streams/{stream_id}`
- `POST /live-streams/{stream_id}/join-requests`,
  `GET /live-streams/{stream_id}/join-requests`,
  `PATCH /live-streams/{stream_id}/join-requests/{request_id}`
- `GET /live-streams/{stream_id}/participants`,
  `GET /live-streams/{stream_id}/viewers`,
  `GET/POST /live-streams/{stream_id}/messages`
- `POST /videos/unlock` — unlocks a creator-priced profile video using the
  internal wallet ledger
- `GET /calls/coin-price`, `/calls/coin-packages`, `/calls/credits`,
  `POST /calls/credits/purchase`, `POST /calls`
- `GET /calls/incoming`, `POST /calls/{call_id}/accept`, `/decline`,
  `/connected`, `/heartbeat`, `/token`, `GET /calls/{call_id}`,
  `DELETE /calls/{call_id}`
- `GET/PUT /admin/call-credits/price` (super admin only)
- `/realtime/ws` — authenticated WebSocket; event cursor uses `?after=<id>`
- `POST /chat/threads/{thread_id}/payment-proposals`
- `GET /chat/meetup-payments/{payment_id}`
- `POST /chat/meetup-payments/{payment_id}/accept`, `/decline`, `/cancel`,
  `/release`, `/refund`, `/disputes`
- `GET /admin/meetup-payments/disputes`,
  `POST /admin/meetup-payments/{payment_id}/resolve` (super admin only)
- `GET /wallet/gifts/catalog`, `/wallet/gifts/owned`, `/wallet/gifts/received`
- `POST /wallet/gifts/buy`, `/wallet/gifts/{gift_type_id}/spend`,
  `/wallet/gifts/{gift_id}/redeem`, `/wallet/gifts/redeem-all`
- `POST /admin/auth/login` (optional `mfaCode`),
  `GET /admin/auth/session`, `POST /admin/auth/logout`
- `GET /admin/auth/mfa/status`, `POST /admin/auth/mfa/setup`,
  `/mfa/enable`, `/mfa/disable`, `POST /admin/auth/password`
- `GET /admin/reviews`, `GET /admin/reviews/{review_id}`
- `GET /admin/reviews/{review_id}/document`
- `POST /admin/reviews/{review_id}/decision`
- `GET /admin/safety/reviews`, `POST /admin/safety/reviews/{review_id}/decision`
- `GET /admin/users/{account_id}/audit`
- `GET /admin/admins`, `PATCH /admin/admins/{admin_id}` (super admin only)
- `GET /admin/users`, `/admin/users/{account_id}` and
  `POST /admin/users/{account_id}/status`,
  `/sessions/revoke`, `/wallet-adjustments`, `/call-credit-adjustments`,
  `/subscription`
- `GET /admin/safety/reports`, `POST /admin/safety/reports/{report_id}/decision`
- `GET /admin/privacy/requests`, `POST /admin/privacy/requests/{request_id}/retry`
- `GET /admin/payouts` (read-only operational inspection)
- `GET /admin/subscription-plans`, `PATCH /admin/subscription-plans/{plan_id}`,
  `GET /admin/subscriptions`
- `GET/POST/PATCH /admin/gift-catalog`
- `GET /admin/live-streams`, `POST /admin/live-streams/{stream_id}/end`
- `GET /admin/content/posts`, `DELETE /admin/content/posts/{post_id}`
- `GET /admin/content/statuses`, `DELETE /admin/content/statuses/{status_id}`
- `GET /admin/audit/events`
- `GET /admin/dashboard` — membership totals and growth, recent engagement,
  active operations, and admin work queues. Super admins also see settled
  wallet-funding volume for the last 30 days; this is funding, not recognized
  revenue.

All signup and sign-in paths enforce a minimum age of 21; existing sessions
belonging to underage accounts are revoked when used. Government ID review is
required for every account; a document upload sets its status to `pending`.
Signup requires a unique 3–30 character username (letters, numbers, and
underscores); username changes are limited to once every 60 days and display
name changes to once every 21 days.
Safety reports and blocks are persisted; blocking immediately hides either
member from discovery, chat, and member interactions. Safety reviewers can
process the resulting queue through the admin API. Chat messages, meetup
payment proposals, call updates, livestream interactions, and gifts are
persisted and delivered through the authenticated WebSocket event stream.
Private chat attachments use authenticated media storage and thread/block
authorization.

Image/video uploads and statuses are persisted. Live-stream join requests,
presence, chat and gifts are server-backed; streams are marked ended by the
worker when the host heartbeat is absent for 60 seconds. Agora tokens are
issued only by the API, and Flingra clients disconnect after polling the ended
state. Profile-video unlocks use
the creator's stored price (capped at ₦3,000); each unlock lasts 30 days,
debits the viewer, and credits the creator. Video unlocks are non-refundable.
Calls use server-side credit billing: one credit on connection covers the
first started minute, then one credit per additional started minute. The
10-, 15-, and 30-minute packages are priced at the current per-credit rate
(default ₦50). Only men pay; calls without a male payer are free. A super admin
can change the per-minute credit price. The background worker is required to settle missed call ticks, expire
unanswered/idle calls, mark stale channels ended, end stale streams, and process
privacy jobs.
Posts may contain at least three owned photos or one owned `post-video`.
Uploads validate the MP4/WebM signature and size; server-side video-duration
transcoding/limits are not currently provided.
Wallet top-ups and Paystack Transfers require valid Paystack credentials and a
publicly reachable `/webhooks/paystack` endpoint configured in the Paystack
dashboard. Bank account numbers are sent to Paystack for
verification/recipient creation and are not stored by Flingra; only the bank,
account name, last four digits, and provider recipient code are retained.
Payouts debit the wallet idempotently and are completed or refunded only after
a signed transfer webhook. If a network failure leaves a payout in
`initiating`, reconcile it with Paystack before retrying; do not submit a
second transfer. Safety check-ins require Termii credentials and an approved
sender ID. VIP purchases and gifts can use funds already present in the
internal ledger. Meetup proposals hold no funds until the recipient accepts;
the payer is debited on acceptance, either party can release held funds, and
only the payer can request a refund. Either party can dispute held funds; only
a super admin can resolve a dispute by releasing to the recipient or refunding
the payer. No automatic release/timeout is enabled. These are internal ledger
holds, not regulated escrow. Referral codes are available, but bonus credits
remain disabled until the reward policy is approved. Ledger amounts are stored
in kobo and displayed in whole naira.

The frontend's chat, safety, posts/status, settings, presence, livestream,
wallet, payout, call, and subscription flows now use the backend APIs. Calls
and livestream media require valid Agora App ID and App Certificate
configuration; wallet checkout and
payouts require Paystack configuration and webhook delivery. Their production
availability cannot be verified from local code alone.

## Synthetic Discover cohort

The optional seed command creates 50 clearly named synthetic profiles across
all 36 states and the FCT. They use reserved `example.test` emails, test-only
email/document verification states, and no real identity documents. The command
is dry-run by default and does not connect to a database unless both `--apply`
and `--confirm-private-database` are passed:

```sh
python -m app.seed_demo_discovery
FLINGRA_DEMO_PROFILES_ENABLED=true python -m app.seed_demo_discovery \
  --apply --confirm-private-database
```

Apply migrations before seeding. To display the cohort, set
`FLINGRA_DEMO_PROFILES_ENABLED=true` on the private API environment as well.
The default is off, so demo profiles are hidden from Discover and profile
details when the flag is disabled. Demo profiles have no photos or videos yet
and use the app's initials fallback; add only media with appropriate usage
rights and model releases. Do not enable this flag on an environment serving
real users.

The demo cohort covers every interest offered by Discover. To update interests
on a cohort that was seeded by an earlier version, run this guarded command in
the private backend environment:

```sh
FLINGRA_DEMO_PROFILES_ENABLED=true python -m app.seed_demo_discovery \
  --apply --confirm-private-database --refresh-interests
```

Admin accounts are separate from user accounts and cannot self-register. After
applying migrations, provision staff accounts from the backend environment
with `python -m app.create_admin`; the first account is a super admin, and
subsequent accounts default to reviewers. Use
`--role reviewer|safety_admin|auditor|super_admin` to select a role explicitly.
For an existing installation, migrated admins receive the reviewer role; create
a super admin with `python -m app.create_admin --role super_admin`. The command
prompts for the email and a confirmed password (minimum 14 characters) without
placing the password in shell history or environment variables. Admin sessions
use separate
`HttpOnly`, cross-origin-compatible `SameSite=None` cookies when secure cookies are enabled (and `SameSite=Lax` locally), scoped to `/admin`, with an 8-hour maximum
life, and require CSRF tokens and an allowlisted `Origin` when origins are
configured. Set `FLINGRA_ADMIN_ALLOWED_ORIGINS` to the separate admin UI
origin(s) in production; otherwise admin requests use the general
`FLINGRA_ALLOWED_ORIGINS` allowlist. Admin login is rate-limited through Redis and locks the account after repeated
failures. Do not expose the admin API without TLS, configured
trusted origins, and available Redis rate-limit storage.

WebSocket origins must match the exact HTTP(S) origin of the API host or an
entry in `FLINGRA_ALLOWED_ORIGINS`. Same-origin clients work without an
allowlist; cross-origin deployments must configure the frontend origin or the
upgrade is rejected.

Admin authorization is role-based and enforced on every protected endpoint:

| Role | Permissions |
| --- | --- |
| `super_admin` | Admin operations; manage staff, member accounts, privacy requests, payouts and audit |
| `reviewer` | View profile/document review queues and details; view documents and decide reviews |
| `safety_admin` | Review safety reports/review requests and suspend or ban members |
| `auditor` | Read user-scoped and platform audit history |

Only a super admin can list or update admin accounts. Role/disable changes are
CSRF-protected and audited; disabling an account revokes its active sessions.
Admins cannot change their own role or status, and the last active super admin
cannot be demoted or disabled. Exact-location access is not implemented by any
current endpoint; if added, it should be restricted to an audited safety-case
workflow rather than granted generally to all admin roles.

Review IDs are prefixed (`profile-<id>` or `document-<id>`). The review queue
supports `type=profile|identity-document|all`, bounded `limit`, and `offset`.
Decision requests require `{"decision":"approved|rejected","reason":"..."}`;
the profile/document state change and audit record commit together. Document
access requires an active admin session and returns a short-lived private
storage URL. Keep the bucket private.

Every request receives an `X-Request-ID`. The append-only
`platform_audit_events` table records successful and failed authentication,
verification and password-reset actions, profile changes/reads, media uploads
and access attempts, and admin review queue/detail/document/decision actions.
Events include the actor, affected account where applicable, outcome,
timestamp, request ID, and narrowly scoped metadata; credentials, tokens,
document contents, and full request bodies are never recorded. Admin audit
access is user-scoped and paginated in chronological order:
`GET /admin/users/{account_id}/audit?limit=50&offset=0`, optionally filtered by
`eventType` and `outcome`. Viewing the queue, a review, a document, or that
user's history is itself audited against the affected account. Unknown-account
authentication attempts are recorded without storing the submitted identifier.
Audit events are protected against update/delete by database triggers; also
grant the runtime database role only the `SELECT` and `INSERT` privileges it
needs on `platform_audit_events`. Define and review a legally appropriate
retention/backup policy before production; append-only does not replace
independent, access-controlled backups or operational monitoring.
New endpoints and background jobs must write an audit event in the same
database transaction as a state change, and record protected-data reads before
returning the data. Use stable event names and safe metadata only; do not log
request bodies, OTPs, passwords, session/CSRF tokens, raw identifiers, or
identity-document contents.

Current event names include `auth.signup`, `auth.login`,
`auth.session.age_denied`,
`auth.contact_verification`, `auth.verification_code_resend`,
`auth.password_reset_requested`, `auth.password_reset_completed`,
`auth.logout`, `auth.csrf.denied`, `profile.own_viewed`, `profile.updated`,
`profile.onboarding_completed`, `media.profile_photo.uploaded`,
`media.identity_document.uploaded`, `media.access`, `admin.login`,
`admin.login_origin.denied`, `admin.account.created`, `admin.logout`,
`admin.csrf.denied`, `admin.review.queue_viewed`,
`admin.review.queue_item_viewed`, `admin.review.details_viewed`,
`admin.review.document_viewed`, `admin.review.decided`, and
`discovery.feed_viewed`, `profile.discoverable_viewed`,
`admin.audit.user_history_viewed`, `admin.account.list_viewed`,
`admin.account.updated`, `admin.account.update_denied`,
`admin.authorization.denied`, `safety.member_blocked`,
`safety.member_unblocked`, `safety.member_reported`,
`safety.emergency_contact_added`, `safety.emergency_contact_removed`,
`safety.blocks_viewed`, `safety.emergency_contacts_viewed`,
`safety.check_ins_viewed`, `chat.thread_created`, `chat.threads_viewed`,
`chat.messages_viewed`, `chat.message_sent`, `content.post_created`,
`content.post_deleted`, `content.own_posts_viewed`,
`content.nearby_statuses_viewed`, `settings.password_changed`,
`settings.sessions_viewed`, `settings.session_revoked`,
`privacy.data_export_requested`, `privacy.account_deletion_requested`,
`privacy.account_deletion_queued`, `wallet.balance_viewed`,
`wallet.transactions_viewed`, `wallet.gift_inventory_viewed`,
`wallet.received_gifts_viewed`, `wallet.gift_purchased`,
`wallet.gift_sent`, `wallet.gifts_redeemed`, `subscription.status_viewed`,
and `subscription.vip_purchased`. Outcomes are
`success`, `failure`, or `denied`. User audit history is chronological (oldest first), with stable
event IDs and request IDs for correlation.

Session cookies are HttpOnly; mutating authenticated endpoints require the
`X-CSRF-Token` value paired with the `flingra_csrf` cookie. When
`FLINGRA_ALLOWED_ORIGINS` is configured, these requests must also carry a
matching `Origin` header. The API applies request-size limits and security
headers. Email verification
and password resets use Brevo's transactional email API and require a configured
API key and verified sender address. The API key is loaded as a secret and is
never included in logs or API error responses. Phone-based signup is
currently unavailable until an SMS provider is configured. Facial/selfie
verification is not used. Completed profiles enter pending moderation for manual admin review. The
backend now supports basic profile/document approval and rejection, safety
reports, blocking, and a safety-review queue. Admin TOTP MFA and password
rotation are implemented; password recovery, automated payout
reconciliation/retry, livestream participant/chat moderation, and chat-message
moderation remain unimplemented.
Apply migration `000028_admin_mfa.sql` before deploying the admin MFA endpoints.
The payout admin surface is read-only to avoid duplicate provider transfers.
The admin frontend exposes member account and wallet history, safety reports,
privacy request retries, payout inspection, content and stream moderation,
subscription and gift catalog controls, wallet adjustments, and platform audit
search. Super admins can inspect and remove private member media; media access
and removal are audit logged. Safety admins can monitor live media and send
warnings or end streams.
User-facing product flows are wired to the backend; external provider settings
and deployment configuration remain environment-specific.

Media endpoints require verified, authenticated accounts and CSRF tokens.
Uploaded JPEG/PNG/WebP images are decoded and re-encoded as JPEG to remove
metadata, with input-size and pixel-count limits. Files are uploaded to
Cloudinary as authenticated assets. MySQL stores the Cloudinary public ID in
`media_objects.object_key`; users receive the backend `/media/{media_id}` URL,
not a provider URL. After authorization, the backend redirects to a
short-lived Cloudinary download URL. Configure the Cloudinary credentials and
apply the `000007` media migration before using these endpoints. Do not upload
sensitive production documents until retention and deletion procedures are in
place. The privacy worker now deletes uploaded objects during account deletion,
revokes sessions and authentication challenges, removes user content, and
anonymizes account/profile identifiers. Financial and safety audit records may
remain for operational or legal retention; define the applicable retention
periods before deployment.

Switching from R2 does not copy existing files to Cloudinary. Migrate any
existing objects before changing providers, or their stored identifiers will no
longer resolve.
