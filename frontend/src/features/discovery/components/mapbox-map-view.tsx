import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Map as MapboxMap, Marker, NavigationControl, useMap } from 'react-map-gl/mapbox'
import { Avatar } from '@/components/ui/avatar'
import { cn } from '@/lib/utils'
import type { MemberProfile } from '@/lib/api/types'
import type { MapEvent } from 'mapbox-gl'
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
        className="relative flex -translate-y-1/2 flex-col items-center cursor-pointer select-none"
      >
        <span
          className={cn(
            'absolute left-1/2 top-full -mt-1 h-2.5 -translate-x-1/2 rounded-full blur-[2px]',
            highlighted ? 'w-10 bg-primary-500/35' : 'w-7 bg-ink-900/20',
          )}
        />
        <Avatar
          name={profile.displayName}
          src={profile.photos[0]}
          size={highlighted ? 'lg' : 'md'}
          className={cn(
            'border-4 shadow-float',
            highlighted ? 'border-primary-500' : 'border-white',
          )}
        />
        <span className="mt-1 max-w-32 truncate rounded-xl border border-white/80 bg-white/95 px-2.5 py-1 text-[10px] font-semibold text-ink-900 shadow-float backdrop-blur-sm">
          {profile.displayName} · {locationLabel || profile.area}
        </span>
      </Link>
    </Marker>
  )
}

function MapboxProfileGroupMarker({ profiles }: { profiles: MemberProfile[] }) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const position = geoPosition(profiles[0])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!position) return null

  return (
    <Marker longitude={position.lng} latitude={position.lat} anchor="center">
      <div ref={containerRef} className="relative">
        <button
          type="button"
          aria-label={`${profiles.length} people in this area`}
          aria-expanded={open}
          onClick={(event) => {
            event.stopPropagation()
            setOpen((current) => !current)
          }}
          className="flex cursor-pointer flex-col items-center rounded-2xl p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
        >
          <span className="flex -space-x-3">
            {profiles.slice(0, 3).map((profile) => (
              <Avatar
                key={profile.id}
                name={profile.displayName}
                src={profile.photos[0]}
                size="md"
                className="border-2 border-white shadow-float"
              />
            ))}
            {profiles.length > 3 && (
              <span className="flex size-11 items-center justify-center rounded-full border-2 border-white bg-primary-600 text-xs font-bold text-white shadow-float">
                +{profiles.length - 3}
              </span>
            )}
          </span>
          <span className="mt-1 rounded-full border border-white/80 bg-white/95 px-2.5 py-1 text-[10px] font-bold text-ink-900 shadow-float backdrop-blur-sm">
            {profiles.length} nearby
          </span>
        </button>
        {open && (
          <div
            role="region"
            aria-label="People in this area"
            className="absolute bottom-full left-1/2 z-10 mb-2 w-64 -translate-x-1/2 overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-float"
          >
            <p className="border-b border-ink-100 px-3 py-2 text-xs font-bold text-ink-900">
              People in this area
            </p>
            <div className="max-h-60 overflow-y-auto p-1">
              {profiles.map((profile) => (
                <Link
                  key={profile.id}
                  to={`/profiles/${encodeURIComponent(profile.id)}`}
                  onClick={() => setOpen(false)}
                  className="flex items-center gap-2 rounded-xl px-2 py-2 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                >
                  <Avatar name={profile.displayName} src={profile.photos[0]} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-ink-900">
                      {profile.displayName}
                    </span>
                    <span className="block truncate text-[10px] text-ink-500">
                      {profile.distanceKm == null
                        ? profile.area
                        : `${profile.distanceKm} km away`}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </Marker>
  )
}

function FitMapToProfiles({
  bounds,
}: {
  bounds: [[number, number], [number, number]] | undefined
}) {
  const { current: map } = useMap()
  const userMovedMap = useRef(false)
  const lastBounds = useRef('')

  useEffect(() => {
    if (!map) return
    const handleMoveStart = (event: MapEvent) => {
      if ('originalEvent' in event && event.originalEvent) userMovedMap.current = true
    }
    map.on('movestart', handleMoveStart)
    return () => {
      map.off('movestart', handleMoveStart)
    }
  }, [map])

  useEffect(() => {
    if (!map || !bounds) return
    const signature = bounds.flat().join(',')
    if (signature === lastBounds.current) return
    lastBounds.current = signature
    if (userMovedMap.current) return
    map.fitBounds(bounds, { padding: 72, maxZoom: 13, duration: 0 })
  }, [bounds, map])

  return null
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
  const profileGroups = new Map<string, MemberProfile[]>()
  for (const profile of profiles) {
    const position = geoPosition(profile)
    if (!position) continue
    const key = `${position.lat}:${position.lng}`
    const group = profileGroups.get(key)
    if (group) group.push(profile)
    else profileGroups.set(key, [profile])
  }
  const positions = [...profileGroups.values()].flatMap((group) => {
    const position = geoPosition(group[0])
    return position ? [[position.lng, position.lat] as [number, number]] : []
  })
  if (userLocation) positions.push([userLocation.longitude, userLocation.latitude])

  let bounds: [[number, number], [number, number]] | undefined
  if (positions.length > 0 && !distanceExpanded) {
    const longitudes = positions.map(([longitude]) => longitude)
    const latitudes = positions.map(([, latitude]) => latitude)
    const minLongitude = Math.min(...longitudes)
    const maxLongitude = Math.max(...longitudes)
    const minLatitude = Math.min(...latitudes)
    const maxLatitude = Math.max(...latitudes)
    const minSpan = 0.02
    const longitudePadding = Math.max(0, minSpan - (maxLongitude - minLongitude)) / 2
    const latitudePadding = Math.max(0, minSpan - (maxLatitude - minLatitude)) / 2
    bounds = [
      [minLongitude - longitudePadding, minLatitude - latitudePadding],
      [maxLongitude + longitudePadding, maxLatitude + latitudePadding],
    ]
  }

  return (
    <div
      className="relative size-full"
      role="region"
      aria-label="Interactive map showing approximate member locations. Select a marker to open profiles."
    >
      <MapboxMap
        key={`${mapCenter.lat}:${mapCenter.lng}:${mapZoom}`}
        mapboxAccessToken={MAPBOX_ACCESS_TOKEN}
        mapStyle="mapbox://styles/mapbox/streets-v12"
        initialViewState={bounds
          ? {
              bounds,
              fitBoundsOptions: { padding: 72, maxZoom: 13 },
            }
          : { longitude: mapCenter.lng, latitude: mapCenter.lat, zoom: mapZoom }}
        scrollZoom={false}
        boxZoom={false}
        dragRotate={false}
        touchPitch={false}
        cooperativeGestures
        style={{ width: '100%', height: '100%' }}
      >
        <FitMapToProfiles bounds={distanceExpanded ? undefined : bounds} />
        <NavigationControl position="top-right" showCompass={false} />
        {userLocation && (
          <Marker longitude={userLocation.longitude} latitude={userLocation.latitude} anchor="center">
            <span className="relative flex size-5 items-center justify-center" aria-hidden="true">
              <span className="absolute size-5 animate-ping rounded-full bg-primary-500/30" />
              <span className="relative size-3 rounded-full border-2 border-white bg-primary-600 shadow-float" />
            </span>
          </Marker>
        )}
        {[...profileGroups.entries()].map(([key, group]) =>
          group.length === 1 ? (
            <MapboxProfileMarker
              key={key}
              profile={group[0]}
              highlighted={group[0].id === highlightedId}
              locationLabel={locationLabel}
            />
          ) : (
            <MapboxProfileGroupMarker key={key} profiles={group} />
          ),
        )}
      </MapboxMap>
    </div>
  )
}
