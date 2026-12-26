# Frontend

This folder contains the frontend application code.

## Google Maps

The Discover page requires a Google Maps key. Configure it in the frontend
environment (for local development, create `frontend/.env`):

```
VITE_API_URL=http://localhost:8000
VITE_SITE_URL=https://flingra.com
VITE_GOOGLE_MAPS_API_KEY=your-key-here
VITE_GOOGLE_MAPS_MAP_ID=your-map-id-here
```

- `VITE_API_URL`: local FastAPI backend URL. Authentication uses this backend;
  other unfinished platform features still use the mock API layer.
- `VITE_GOOGLE_MAPS_API_KEY`: Google Cloud Console → APIs & Services → Credentials.
  Requires a billing account and the Maps JavaScript API enabled on the project.
  Restrict this browser key to the frontend website origins and Maps JavaScript API.
- `VITE_GOOGLE_MAPS_MAP_ID` (optional): Google Cloud Console → Maps → Map
  Management → create a map ID if you want to apply a cloud-based map style.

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

Onboarding maps use Google Maps. Location search uses OpenStreetMap Nominatim
with Photon as a fallback and does not require a Google server key. Approximate
reverse geocoding optionally uses the backend's `FLINGRA_OPENCAGE_API_KEY` and
falls back to Nominatim. The browser Maps JavaScript key above is still required
to display interactive maps. Restart `npm run dev` after changing local
environment settings.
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
