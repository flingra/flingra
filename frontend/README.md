# Frontend

This folder contains the frontend application code.

## Mapbox

Discover and onboarding maps use Mapbox. Configure a public Mapbox access token
in the frontend environment (for local development, create `frontend/.env`):

```
VITE_API_URL=http://localhost:8000
VITE_SITE_URL=https://flingra.com
VITE_MAPBOX_ACCESS_TOKEN=pk.your-public-token
```

- `VITE_API_URL`: local FastAPI backend URL. Authentication uses this backend;
  other unfinished platform features still use the mock API layer.
- `VITE_MAPBOX_ACCESS_TOKEN`: create a public token in your Mapbox account and
  restrict it to the frontend website origins. The map uses Mapbox Streets.
  Set this build-time variable in the frontend deployment environment as well.
  Discover distinguishes a missing or malformed token from Mapbox rejecting
  the token or failing to load the style.

The frontend never replaces Mapbox. Discover uses it for circular user
markers, while the backend remains the authority for eligibility and
approximate locations.

### Discover map behavior

- The feed remains an independent six-item paginated feed.
- The map calls `GET /discovery/map` with the chosen origin and active
  discovery radius. It follows `nextCursor` through 100-item pages and replaces
  the marker snapshot after every successful refresh.
- Each eligible profile appears as an approximately 44px circular photo marker.
  Individual markers navigate to `/profiles/{id}`. Zoom-aware screen-position
  grouping opens a list of individual profiles instead of permanently hiding
  overlapping users.
- Image load failures fall back to initials, and the avatar retry state resets
  when a photo URL changes.
- The map refreshes every 30 seconds only while Discover is mounted and polling
  is allowed by React Query; it does not poll in the background.
- The map shows a useful empty state, loading state, and retryable error state.

### Map and live-location privacy

The `Visible on map` preference is separate from live-location sharing:

- **Visible on map** controls whether the account may appear.
- **Share location** controls whether fresh live GPS updates are published.
- Turning off live sharing does not turn off map visibility.
- While live sharing is active, the map may use recent live coordinates.
- After live sharing expires or stops, an opted-in account may fall back to
  saved approximate coordinates, where available.
- Existing accounts default to map visibility off. Users may also change the
  preference in Privacy Settings.

The backend never returns exact coordinates to map consumers; only rounded
approximate coordinates and a rounded distance are returned. It applies exact
radius filtering and discovery, verification, moderation, age, audience,
block, and account eligibility rules on the server.

## Vercel API routing

`vercel.json` forwards normal `/api/*` requests to the main Render backend,
`https://flingra.onrender.com`. No API URL environment variable is needed in
Vercel. Keep
`FLINGRA_ALLOWED_ORIGINS` on the backend set to the exact frontend origins,
for example `["https://dev.flingra.com","https://flingra.com"]`, for origin and
CSRF validation. Local development should continue using the direct backend
URL, such as `http://localhost:8000`.

Realtime updates connect directly to the backend WebSocket endpoint, bypassing
the polling proxy. The frontend defaults to `wss://flingra.onrender.com`; if
the backend has a different public URL, set the Vercel build-time environment
variable `VITE_API_WS_URL` to its HTTPS origin (for example,
`https://api.example.com`) and redeploy. The backend must allow the frontend
origin and have `FLINGRA_RATE_LIMIT_REDIS_URL` configured. Clients retain
slower polling as a fallback if WebSockets or Redis are unavailable.

Polling reads can be sent from a Vercel Function directly to the separate
Render polling backend, `https://flingra-r9e3.onrender.com`, without going
through the main backend. The Vercel Function serves `/api/polling`, forwards
allowlisted reads, and passes the session cookie along. Set the server-side
Vercel environment variable `POLLING_API_URL` to the polling service's HTTPS
base URL (no endpoint path, query, or fragment); it defaults to
`https://flingra-r9e3.onrender.com`. Local development defaults to
`http://localhost:8000` and can override it with `VITE_API_URL`.

`/discovery/map` must be included in the polling allowlist. In production,
the frontend uses the polling proxy for this read, while local development
calls the configured API URL directly.

Location search and reverse geocoding use Mapbox when the backend has
`FLINGRA_MAPBOX_GEOCODING_TOKEN` configured, with Nominatim/Photon and OpenCage
fallbacks. The backend token is separate from the public map-display token.
Because selected locations can be saved to profiles, the backend requests
permanent Mapbox geocoding, which is billed separately. Keep that token on the
backend only.
Restart `npm run dev` after changing local environment settings.
On mobile, Discover uses cooperative map gestures: one finger scrolls the page,
and two fingers pan or zoom the map.
Discover requests a fresh browser location when opened and uses it to center
the map and sort nearby profiles. This does not publish or save live location;
that remains a separate, opt-in action. If access is denied, Discover uses the
saved profile area when coordinates are available and lets the member search
for another area. The browser may remember a denied permission, which must be
changed in its site settings before it will ask again.

## Google sign-in

The backend's `FLINGRA_GOOGLE_CLIENT_ID` must be a Google OAuth Web client ID.
In Google Cloud Console, add the exact frontend origin (for example,
`https://dev.flingra.com`) under **Authorized JavaScript origins**. This is
separate from the Maps API key and from the backend CORS allow-list.
