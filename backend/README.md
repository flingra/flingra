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

Super admins can inspect any wallet top-up by reference from the Wallet
top-up issues page. The audit view includes payment lifecycle timestamps,
provider verification details, matching wallet-ledger entries, request IDs,
and sessions that overlapped the payment. Payment events now capture the
trusted client IP, user-agent, and authenticated session ID for user-initiated
requests; admin reconciliation records the admin actor, request IP, and
user-agent. Client IP resolution honors only configured trusted proxy CIDRs.
Older events do not contain IP/session context retroactively, and a session
that overlaps a payment timestamp is not proof that it initiated the payment.
For legacy payments without a stable ledger link, same-account/same-amount
entries in the intent’s timestamp window are explicitly labeled candidates,
not definitive matches.

The admin Payouts page also has a global payout-processing pause. While
paused, new payout requests are rejected before the wallet is debited,
automatic payout reconciliation stops, and signed Paystack transfer webhooks
are persisted for processing after payouts resume. This cannot recall bank
transfers already submitted to Paystack. Pause/resume actions require a
reason and are written to the admin audit log.

Configure MySQL either with `FLINGRA_DATABASE_URL` (SQLAlchemy URL) or with
these separate fields in `backend/.env`:

- `FLINGRA_DB_HOST`, `FLINGRA_DB_PORT`, `FLINGRA_DB_NAME`
- `FLINGRA_DB_USER`, `FLINGRA_DB_PASSWORD`
- `FLINGRA_DB_SSL_MODE` (use `REQUIRED` for encrypted Aiven connections)
- `FLINGRA_DB_SSL_CA` (optional CA certificate path; when provided, the
  certificate and server identity are verified)
- `FLINGRA_DB_POOL_SIZE` (default `5`, valid range `1`–`50`)
- `FLINGRA_DB_MAX_OVERFLOW` (default `5`, valid range `0`–`50`)
- `FLINGRA_DB_POOL_TIMEOUT` (default `30` seconds, valid range greater than `0`
  through `300`)

The separate fields avoid URL-encoding issues in passwords. Keep `.env`
uncommitted and do not share database credentials. For production, prefer
`VERIFY_IDENTITY` with the CA certificate downloaded from your database
provider. `REQUIRED` without a CA encrypts traffic but does not authenticate
the server certificate.

### Database connection budget and scaling

The SQLAlchemy pool is configured separately in every database-using process.
For MySQL, each process can hold up to
`FLINGRA_DB_POOL_SIZE + FLINGRA_DB_MAX_OVERFLOW` simultaneous connections;
overflow connections are temporary, while up to `POOL_SIZE` connections may
remain idle in that process's pool. Defaults therefore permit up to 10
connections per process, with up to 5 retained idle connections. The pool is
created lazily, so this is a peak capacity, not a startup reservation.

Calculate the application peak as:

```text
(API replicas * Uvicorn workers per replica + background worker processes)
* (pool size + max overflow)
```

For example, 2 API replicas with 2 Uvicorn workers each and 1 separate
background worker, using the defaults, allow up to
`(2 * 2 + 1) * (5 + 5) = 50` application connections. Include migration
commands, admin scripts, other services, and database-provider/system
connections in the total server budget, and leave headroom below the database
connection limit. Reduce pool settings or process counts if the resulting
budget is too high. A pool timeout bounds how long excess requests wait for a
connection; when a pool is exhausted, the API returns `503` with
`Retry-After: 1` rather than adding an IP-based throttle that could penalize
normal users behind shared NAT.

If `FLINGRA_MIGRATION_DATABASE_URL` resolves to a different URL than the
runtime database URL, startup also caches a separate migration engine in every
API worker process. Conservatively add one pool capacity per API worker that
uses that separate URL (and account for each standalone migration command as
its own process); if both URLs reach the same server, those connections count
against the same server limit.

Before horizontally scaling the API or increasing Uvicorn workers, also
resolve public Nominatim coordination: its one-request-per-second gate and
geocoding caches are currently in-process, so separate workers/replicas do not
share the limit. Keep exactly one API process total while using public
Nominatim, or, before scaling out, replace that dependency with another
geocoder or implement and verify a shared distributed limiter. Do not treat
multiple instances using the current in-process gate as safe for Nominatim.

### Discover map architecture

Discover uses two independent read paths:

- `GET /discovery` remains the six-item paginated feed.
- `GET /discovery/map` is dedicated to map markers and paginates in 100-item
  pages using `nextCursor`.

The map endpoint requires an origin (`latitude` and `longitude`) and validates
an optional radius of 1–200 km, defaulting to 25 km. It reuses the existing
profile eligibility helper, preserving account state, email verification,
onboarding, moderation, document verification, age, identity/audience,
interests, live-only status, demo-profile, and block rules. VIP status does not
bypass the map radius.

The query bounding-box prefilters live or saved coordinates, then server-side
Haversine calculations enforce the exact radius and exclude users with no
usable coordinate. The migration adds B-tree indexes for saved and live
coordinates. SQLite query-plan verification showed both indexes used for
bounding-box reads; exact Haversine filtering remains server-side.

Map `showOnMap` is independent of live sharing:

- `show_on_map` is `FALSE` by default for every existing and newly created
  account.
- `showOnMap=true` permits appearance on the map.
- Active live coordinates are used for at most five minutes.
- When live sharing expires or is disabled, an opted-in account may use its
  saved approximate coordinate.
- Turning live sharing off does not change `show_on_map`.
- Turning map visibility off removes the account from subsequent map results.

Map responses contain only `id`, `displayName`, `photo`, `latitude`,
`longitude`, and `distanceKm`. Coordinates are rounded to two decimal places;
exact saved/live GPS coordinates and sharing timestamps are never returned.
Profile/feed responses do not expose candidate coordinates.

Profile-photo access uses media-object ownership/reference checks plus current
discovery eligibility. Legitimate accepted-conversation participants retain
access even if discovery preferences later exclude each other, provided they
have an accepted interest pair and an existing chat thread and are not blocked.
The owner must remain active, onboarded, approved, email-verified, and
document-verified. This exception does not affect map visibility or discovery
rules.

The frontend uses 44px circular photo markers, screen-position groups for
overlapping avatars, and individual profile links from groups. It polls
`/discovery/map` every 30 seconds only in the foreground and replaces the
marker snapshot after successful refresh.

### Staging capacity test and rollout

There is no finite “unlimited users” setting. Establish a measured capacity
envelope for the actual hosting plan, database limit, Redis plan, and Cloudinary
quota before increasing traffic. The API does not currently export
Prometheus-style route, SQLAlchemy pool, or worker-queue metrics. Use hosting
ingress metrics for route-level results, database and Redis provider dashboards
for dependency limits, and worker logs plus queue queries for background work.
Do not treat missing metrics as zero load.

Record these signals at each load step:

| Area | Signals |
| --- | --- |
| API | Requests/second, p50/p95/p99 latency, 4xx/5xx/429/503 rates, and pool-exhaustion warnings, grouped by HTTP method and normalized route template. |
| MySQL | Connections used versus provider limit, CPU, query latency/slow queries, lock waits, and storage. Compare connection peaks with the per-process budget above. |
| Redis | Connections, CPU, memory, command latency/errors, and Pub/Sub availability. Track WebSocket disconnect/reconnect and HTTP fallback behavior in the test client. |
| Worker | Privacy requests queued/processing/failed, oldest queued age, cycle duration, and logged failures; also verify call and stream lifecycle jobs complete. |
| Media | Upload latency/failures and bytes transferred through the API versus Cloudinary; monitor Cloudinary quota and pending upload-intent cleanup. |

Use synthetic accounts and data in an isolated staging environment. Keep metric
labels to method and route template—never raw path IDs, query strings, request
bodies, media IDs, tokens, or account data. For each scenario, warm up, record a
baseline, then increase concurrent users and request rate in small steps while
holding each step long enough to observe queues and provider metrics. Before
starting, define product latency/error objectives and stop limits below each
provider quota. Stop the ramp if an objective is breached, pool timeouts or
5xx errors rise, a dependency approaches its limit, or worker queue age grows
without recovering. Record the last stable concurrency and throughput, the
first bottleneck, and remaining headroom; do not infer production capacity from
a local test.

Exercise these separate and mixed workloads:

- Paginated discovery over a production-shaped synthetic profile set, including
  age/interest/distance filters and nearby-video results.
- Chat inbox and message activity with a healthy WebSocket, then a controlled
  WebSocket outage to measure the slower database-backed fallback.
- Livestream hosts, viewers, participant changes, messages, and join requests;
  separately exercise calls, heartbeats, and lifecycle cleanup.
- Concurrent large direct-to-Cloudinary video uploads and small API-proxied
  photo/attachment uploads, including failed and abandoned uploads.
- A privacy-request backlog while the single background worker is running;
  verify queue age returns to normal and that one worker does not exceed its
  database connection allocation.

For rollout, first apply pending migrations to a backed-up staging database
with the migration account, verify readiness and migration `000037`, and
configure the signed Cloudinary video preset before enabling large direct
uploads. Deploy the API and one supervised background worker, then the
compatible frontend. Confirm database/Redis readiness, discovery privacy and
pagination, WebSocket reconnect/fallback, media ownership/size checks, and
worker cleanup before running the staged ramp. Increase API replicas only after
the Nominatim coordination gate above is resolved and the full API, migration,
worker, and system connection budget fits the database limit.

If a canary fails, stop the ramp and return traffic to the last stable API
capacity. Roll back the frontend to use the existing API upload path if direct
uploads fail; do not remove migration `000037` or its table while pending
intents or direct-upload media records exist. Preserve already-created media
objects, allow expired intents to be cleaned up, and verify readiness and worker
queues before resuming traffic. Do not run load tests against production.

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
- `FLINGRA_MAPBOX_GEOCODING_TOKEN` — optional server-only Mapbox access token
  with geocoding access. When configured, Mapbox is the primary forward and
  reverse geocoder; results fall back to Nominatim/Photon and OpenCage as
  applicable. Requests use permanent geocoding because chosen areas may be
  saved to profiles. Permanent geocoding is billed separately; keep this token
  out of frontend variables and source control. Provider HTTP failures,
  timeouts, rate limits, invalid JSON, and unexpected payloads are logged
  without logging query credentials. If every forward-geocoding provider is
  unavailable, the API returns a temporary-unavailability error rather than
  inventing coordinates for a guessed place.
- `FLINGRA_OPENCAGE_API_KEY` — optional server-side OpenCage fallback for
  reverse geocoding. If a detailed reverse lookup has no named locality,
  Nominatim retries at broader zoom levels to return a nearby town, city, or
  state where available.
- `FLINGRA_NOMINATIM_USER_AGENT` — optional identifying User-Agent for requests
  to the public Nominatim service. Set a real app name and contact URL or email
  for production. Nominatim is a fallback provider and permits at most one
  request per second per application. Its in-process limiter does not coordinate
  workers or replicas; use a shared limiter or disable this fallback before
  scaling requests across multiple API processes. The frontend displays
  OpenStreetMap attribution when fallback results are used.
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
- `FLINGRA_CLOUDINARY_VIDEO_UPLOAD_PRESET` — signed Cloudinary upload preset
  for direct video uploads. Keep the preset signed and configure it to allow
  only MP4/WebM, authenticated delivery, and a maximum file size no larger than
  `FLINGRA_VIDEO_UPLOAD_MAX_BYTES`.
- `FLINGRA_MEDIA_UPLOAD_MAX_BYTES` — maximum size of each uploaded image
  (default 10 MiB).
- `FLINGRA_VIDEO_UPLOAD_MAX_BYTES` — maximum size of each uploaded video
  (default 50 MiB).

Configure Redis before exposing auth routes, for example with
`FLINGRA_RATE_LIMIT_REDIS_URL=redis://localhost:6379/0`. Sensitive auth routes
fail closed with `503` if Redis is missing or unavailable; `/health/ready`
also reports the service as unavailable while rate limiting is enabled. Redis
is a production dependency for shared rate limits and realtime signaling, not
an optional fail-open cache. If Redis becomes unavailable, sensitive
rate-limited routes return `503`; readiness fails, and realtime push can
degrade to slower database-backed polling for already-connected WebSocket
clients. Issuing new WebSocket tickets also requires Redis, so new realtime
connections may be unavailable until Redis recovers. `/health/live` remains a
process-only check; `/health/ready` verifies Redis when rate limiting is
enabled. Do not disable rate limiting in a deployed environment. When running
behind a reverse proxy, configure Uvicorn's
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
also applies signed direct-video upload intent storage, migration
`000039_discovery_map_visibility.sql`, wallet payment review tracking in
`000040_wallet_payment_review.sql`, curated gift catalog updates in
`000041_curated_digital_gifts.sql`, the monitored-account action table in
`000042_monitored_account_actions.sql`, and the admin permissions column in
`000043_admin_capabilities.sql`. Applied migration filenames are recorded in
`schema_migrations`.

Migration `000039` adds `profiles.show_on_map` with a `FALSE` default and
saved/live coordinate indexes. It is forward-only, consistent with the existing
numbered SQL migration convention. Before deployment, back up the database,
test pending migrations against a production-shaped database copy, and then
deploy them through the migration account or `python -m app.migrate`. Migration
`000039` does not opt existing users in. Deploy pending migrations before
enabling the matching frontend controls.
For a database containing the legacy tables but no migration history, it marks
the four existing migrations as the baseline, then applies the remaining
migrations in order.
Review and back up a non-disposable database before applying schema changes.
Migrations `000041`–`000043` do not create three tables: the gift catalog and
subscription plan tables already exist from earlier migrations, `000042` adds
`monitored_accounts`, and `000043` adds `admin_users.permissions`.

Run the API with:

```sh
python -m uvicorn app.main:app --reload
```

### Run with Docker Compose

Docker Compose runs the API and Redis by default when the API is selected.
MySQL remains the database configured in `backend/.env`; copy your existing
local settings there before starting:

The API is available at `http://localhost:8000`. Compose points the API at its
Redis service for rate limiting. If MySQL is running on the host machine rather
than a remote provider, set `FLINGRA_DB_HOST=host.docker.internal` in
`backend/.env` instead of `localhost`. The worker is a separate, opt-in Compose
service and is not started with the API:

```sh
# API and Redis only
docker compose up --build api

# In a separate terminal, run the single background worker continuously
docker compose --profile worker up --build worker

# Or run one worker cycle and exit
docker compose --profile worker run --rm worker python -m app.privacy_worker
```

Stop services with `docker compose down`. The worker uses the same database
settings and has its own SQLAlchemy pool; include it as one process in the
connection budget. Run one worker process unless concurrent execution for all
worker tasks has been specifically verified.

`GET /health/live` checks that the process is running. `GET /health/ready`
checks that the database is configured, reachable, and its migrations have
completed, and checks Redis when rate limiting is enabled. On startup, the
Uvicorn terminal logs database connection and migration results; the API still
starts if the database is unavailable so the process liveness endpoint remains
usable.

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
server state. Keep it running as a separate process/service; do not replace the
web command with this command or launch it inside each API process. A deployment
platform without a separate worker service can run one scheduled/always-on
worker process only if its execution model supports the required continuous
loop; otherwise privacy jobs and lifecycle cleanup will be delayed or missed.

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
- `GET /discovery/map` — privacy-safe, paginated nearby-map markers using the
  dedicated map visibility preference and exact server-side radius filtering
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
dashboard. The supervised background worker also re-verifies up to ten pending
wallet top-ups every minute, so successful payments can settle even when a
customer closes checkout before the browser callback or webhook delivery is
missed. Keep one worker process running for this recovery path. Bank account
numbers are sent to Paystack for verification/recipient creation and are not
stored by Flingra; only the bank, account name, last four digits, and provider
recipient code are retained.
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

To add a separate 50-profile cohort scattered around Abuja:

```sh
FLINGRA_DEMO_PROFILES_ENABLED=true python -m app.seed_demo_discovery \
  --location abuja --count 50 --cohort discover-abuja-50 \
  --apply --confirm-private-database
```

Apply migrations before seeding. To display the cohort, set
`FLINGRA_DEMO_PROFILES_ENABLED=true` on the private API environment as well.
The default is off, so demo profiles are hidden from Discover and profile
details when the flag is disabled. Demo profiles have no photos or videos yet
and use the app's initials fallback; add only media with appropriate usage
rights and model releases. Do not enable this flag on an environment serving
real users.

For map testing, enable the Abuja cohort's map visibility in the private
database:

```sql
UPDATE profiles
SET show_on_map = TRUE
WHERE demo_cohort_id = 'discover-abuja-50';
```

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
search. Super admins can review successful Paystack charges that did not match
their wallet top-up and, after checking the provider transaction, credit the
requested amount through an audited, one-time reconciliation. Super admins can
also inspect and remove private member media; media access and removal are audit
logged. Safety admins can monitor live media and send warnings or end streams.
User-facing product flows are wired to the backend; external provider settings
and deployment configuration remain environment-specific.

### Discover map verification

Automated verification currently includes 225 passing backend tests, including
map visibility, live-coordinate fallback, saved coordinates, blocked and
outside-radius users, ineligible profiles, map pagination, overlapping
coordinates, empty results, radius validation, migration behavior,
profile-photo authorization, accepted-conversation photo access, and existing
Discover feed regressions. Frontend build/TypeScript and lint checks also pass.

Manual two-device verification procedure:

1. Use two separate Flingra accounts on separate devices or browsers.
2. Set both accounts to `Discoverable by: Everyone`, `Who you want to discover:
   Everyone`, and enable a verified onboarding profile.
3. On Account A, enable `Visible on map`. Enable live sharing and grant
   location permission, or save a profile location/area.
4. On Account B, open Discover, enable Distance, select a nearby location, and
   set a radius that includes Account A.
5. Wait up to 30 seconds. Account A should appear as a circular profile photo
   and click-through should open Account A's profile.
6. Test overlapping positions by placing accounts at the same approximate
   coordinate. Grouping should reveal a list of individual profiles.
7. On Account A, disable `Visible on map` while leaving live sharing unchanged.
   Wait up to 30 seconds on Account B; Account A's marker must disappear
   without reloading Discover.
8. Re-enable `Visible on map`. Disable live sharing. Account A should remain
   visible at a saved approximate location when it has one. It should not appear
   solely from stale/live coordinates after the five-minute live-location expiry.
9. Verify the marker disappears for blocked users, users outside the radius,
   and accounts that fail verification, moderation, onboarding, or audience
   eligibility.

These instructions are for staging/manual QA. They do not establish that a
production migration or deployment has occurred.

Media endpoints require verified, authenticated accounts and CSRF tokens.
Uploaded JPEG/PNG/WebP images are decoded and re-encoded as JPEG to remove
metadata, with input-size and pixel-count limits. Files are uploaded to
Cloudinary as authenticated assets. MySQL stores the Cloudinary public ID in
`media_objects.object_key`; users receive the backend `/media/{media_id}` URL,
not a provider URL. After authorization, the backend redirects to a
short-lived Cloudinary download URL. Configure the Cloudinary credentials and
apply the `000007` media migration and newer pending migrations before using
these endpoints. MP4/WebM videos larger than 8 MiB use a short-lived
server-signed Cloudinary upload intent; images, smaller
videos, identity documents, and chat attachments retain their existing API
upload endpoints. Direct video uploads require the signed Cloudinary preset
configured by `FLINGRA_CLOUDINARY_VIDEO_UPLOAD_PRESET`; without it, the direct
path returns `503`. The server chooses the Cloudinary public ID and purpose,
binds them to the authenticated account in MySQL, and fetches asset metadata
from Cloudinary before checking ownership, authenticated asset type, actual
format, and byte count. The browser does not choose the stored object key or
accepted media metadata. Because direct video bytes never pass through the
API, `media_objects.sha256` is null for these assets; size and format come from
Cloudinary's server-side resource API. Do not upload
sensitive production documents until retention and deletion procedures are in
place. The privacy worker now deletes uploaded objects during account deletion,
revokes sessions and authentication challenges, removes user content, and
anonymizes account/profile identifiers. Financial and safety audit records may
remain for operational or legal retention; define the applicable retention
periods before deployment.

Switching from R2 does not copy existing files to Cloudinary. Migrate any
existing objects before changing providers, or their stored identifiers will no
longer resolve.
