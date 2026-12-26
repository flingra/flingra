import { Link } from 'react-router-dom'
import { Map, Marker } from 'react-map-gl/mapbox'
import { cn } from '@/lib/utils'
import type { MemberProfile } from '@/lib/api/types'
import { DISCOVERY_MAP_ZOOM, geoPosition, LAGOS_CENTER } from './map-utils'
import { usePrefetchProfile } from '../hooks/use-prefetch-profile'

const MAPBOX_ACCESS_TOKEN = (import.meta.env.VITE_MAPBOX_ACCESS_TOKEN as string | undefined)?.trim()

export function isMapboxConfigured() {
  return MAPBOX_ACCESS_TOKEN?.startsWith('pk.') === true && MAPBOX_ACCESS_TOKEN.length > 20
}

function MapboxProfileMarker({
  profile,
  highlighted,
  locationLabel,
}: {
  profile: MemberProfile
  highlighted: boolean
  locationLabel?: string
}) {
  const prefetchProfile = usePrefetchProfile(profile.id)
  const position = geoPosition(profile)
  if (!position) return null

  return (
    <Marker longitude={position.lng} latitude={position.lat} anchor="center">
      <Link
        to={`/profiles/${profile.id}`}
        {...prefetchProfile}
        aria-label={`View ${profile.displayName}'s profile`}
        className="relative block -translate-y-1/2 cursor-pointer select-none"
      >
        <span
          className={cn(
            'absolute left-1/2 top-full -mt-1 h-2.5 -translate-x-1/2 rounded-full blur-[2px]',
            highlighted ? 'w-10 bg-primary-500/35' : 'w-7 bg-ink-900/20',
          )}
        />
        <div className="flex flex-col items-center">
          {profile.photos[0] ? (
            <img
              src={profile.photos[0]}
              alt=""
              className={cn(
                'rounded-full border-4 object-cover shadow-float',
                highlighted ? 'size-14 border-primary-500' : 'size-12 border-white',
              )}
            />
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                'flex items-center justify-center rounded-full border-4 bg-primary-100 font-semibold text-primary-700 shadow-float',
                highlighted ? 'size-14 border-primary-500' : 'size-12 border-white',
              )}
            >
              {profile.displayName.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="mt-1 max-w-32 rounded-xl border border-white/80 bg-white/95 px-2.5 py-1 text-center shadow-float backdrop-blur-sm">
            <p className="truncate text-xs font-bold leading-tight text-ink-900">{profile.displayName}</p>
            <p className="truncate text-[10px] leading-tight text-ink-500">{locationLabel || profile.area}</p>
          </div>
        </div>
      </Link>
    </Marker>
  )
}

export function MapboxMapView({
  profiles,
  highlightedId,
  center,
  zoom = DISCOVERY_MAP_ZOOM,
  locationLabel,
  userLocation,
  distanceExpanded = false,
}: {
  profiles: MemberProfile[]
  highlightedId?: string
  center?: { lat: number; lng: number }
  zoom?: number
  locationLabel?: string
  userLocation?: { latitude: number; longitude: number } | null
  distanceExpanded?: boolean
}) {
  if (!MAPBOX_ACCESS_TOKEN || !isMapboxConfigured()) return null

  const mapCenter = center ?? LAGOS_CENTER
  const mapZoom = distanceExpanded ? 1 : zoom

  return (
    <div
      className="relative size-full"
      role="region"
      aria-label="Read-only map showing approximate member locations. Select an avatar to open a profile."
    >
      <Map
        key={`${mapCenter.lat}:${mapCenter.lng}:${mapZoom}`}
        mapboxAccessToken={MAPBOX_ACCESS_TOKEN}
        mapStyle="mapbox://styles/mapbox/streets-v12"
        initialViewState={{ longitude: mapCenter.lng, latitude: mapCenter.lat, zoom: mapZoom }}
        interactive={false}
        style={{ width: '100%', height: '100%' }}
      >
        {userLocation && (
          <Marker longitude={userLocation.longitude} latitude={userLocation.latitude} anchor="center">
            <span className="relative flex size-5 items-center justify-center" aria-hidden="true">
              <span className="absolute size-5 animate-ping rounded-full bg-primary-500/30" />
              <span className="relative size-3 rounded-full border-2 border-white bg-primary-600 shadow-float" />
            </span>
          </Marker>
        )}
        {profiles.map((profile) => (
          <MapboxProfileMarker
            key={profile.id}
            profile={profile}
            highlighted={profile.id === highlightedId}
            locationLabel={locationLabel}
          />
        ))}
      </Map>
    </div>
  )
}
