import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import mapboxgl from 'mapbox-gl'
import { Map as MapboxMap, Marker, NavigationControl, Popup, useMap } from 'react-map-gl/mapbox'
import { Avatar } from '@/components/ui/avatar'
import type { NearbyMapProfile } from '@/lib/api/types'
import type { ErrorEvent, MapEvent } from 'mapbox-gl'
import { DISCOVERY_MAP_ZOOM, geoPosition, LAGOS_CENTER } from './map-utils'
import { usePrefetchProfile } from '../hooks/use-prefetch-profile'

Object.defineProperty(mapboxgl.config, 'EVENTS_URL', {
  configurable: true,
  value: null,
})

const MAPBOX_ACCESS_TOKEN = (import.meta.env.VITE_MAPBOX_ACCESS_TOKEN as string | undefined)?.trim()

export type MapboxMapStatus = 'loading' | 'ready' | 'token-error' | 'style-error'

export function getMapboxConfigurationIssue(): 'missing-token' | 'invalid-token' | null {
  if (!MAPBOX_ACCESS_TOKEN) return 'missing-token'
  if (!MAPBOX_ACCESS_TOKEN.startsWith('pk.') || MAPBOX_ACCESS_TOKEN.length <= 20) {
    return 'invalid-token'
  }
  return null
}

export function isMapboxConfigured() {
  return getMapboxConfigurationIssue() === null
}

function getMapboxErrorStatus(event: ErrorEvent): Extract<MapboxMapStatus, 'token-error' | 'style-error'> {
  const message = event.error.message.toLowerCase()
  return /\b(?:401|403)\b|unauthori[sz]ed|access token|invalid token|not authorized|forbidden/.test(message)
    ? 'token-error'
    : 'style-error'
}

function MapboxProfileMarker({
  profile,
}: {
  profile: NearbyMapProfile
}) {
  const prefetchProfile = usePrefetchProfile(profile.id)
  const position = geoPosition(profile)
  if (!position) return null

  return (
    <Marker longitude={position.lng} latitude={position.lat} anchor="center">
      <Link
        to={`/profiles/${encodeURIComponent(profile.id)}`}
        {...prefetchProfile}
        aria-label={`View ${profile.displayName}'s profile`}
        title={`View ${profile.displayName}'s profile`}
        className="flex size-11 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2"
      >
        <Avatar
          name={profile.displayName}
          src={profile.photo ?? undefined}
          size="md"
          className="border-2 border-white ring-2 ring-primary-500/80 ring-offset-1 ring-offset-white shadow-float"
        />
      </Link>
    </Marker>
  )
}

function MapboxProfileGroupMarker({ profiles }: { profiles: NearbyMapProfile[] }) {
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
    <>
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
                  src={profile.photo ?? undefined}
                  size="md"
                  className="border-2 border-white ring-1 ring-primary-500/70 shadow-float"
                />
              ))}
              {profiles.length > 3 && (
                <span className="flex size-11 items-center justify-center rounded-full border-2 border-white bg-primary-600 text-xs font-bold text-white shadow-float">
                  {profiles.length}
                </span>
              )}
            </span>
          </button>
        </div>
      </Marker>
      {open && (
        <Popup
          longitude={position.lng}
          latitude={position.lat}
          anchor="left"
          offset={18}
          closeButton={false}
          closeOnClick={false}
          maxWidth="none"
          className="flingra-map-profile-popup"
        >
          <div
            role="region"
            aria-label="People in this area"
            className="w-64 overflow-hidden rounded-2xl border border-ink-100 bg-white"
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
                  <Avatar name={profile.displayName} src={profile.photo ?? undefined} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-ink-900">
                      {profile.displayName}
                    </span>
                    <span className="block truncate text-[10px] text-ink-500">
                      {profile.distanceKm} km away
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </Popup>
      )}
    </>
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

function MapboxProfileMarkers({ profiles }: { profiles: NearbyMapProfile[] }) {
  const { current: map } = useMap()
  const [groups, setGroups] = useState<NearbyMapProfile[][]>([])

  useEffect(() => {
    if (!map) return
    const updateGroups = () => {
      const nextGroups = new Map<string, NearbyMapProfile[]>()
      for (const profile of profiles) {
        const position = geoPosition(profile)
        if (!position) continue
        const point = map.project([position.lng, position.lat])
        const key = `${Math.floor(point.x / 56)}:${Math.floor(point.y / 56)}`
        const group = nextGroups.get(key)
        if (group) group.push(profile)
        else nextGroups.set(key, [profile])
      }
      setGroups([...nextGroups.values()])
    }

    updateGroups()
    map.on('moveend', updateGroups)
    map.on('zoomend', updateGroups)
    map.on('resize', updateGroups)
    return () => {
      map.off('moveend', updateGroups)
      map.off('zoomend', updateGroups)
      map.off('resize', updateGroups)
    }
  }, [map, profiles])

  return groups.map((group) =>
    group.length === 1 ? (
      <MapboxProfileMarker key={group[0].id} profile={group[0]} />
    ) : (
      <MapboxProfileGroupMarker
        key={group.map((profile) => profile.id).join(':')}
        profiles={group}
      />
    ),
  )
}

export function MapboxMapView({
  profiles,
  center,
  zoom = DISCOVERY_MAP_ZOOM,
  userLocation,
  onStatusChange,
}: {
  profiles: NearbyMapProfile[]
  center?: { lat: number; lng: number }
  zoom?: number
  userLocation?: { latitude: number; longitude: number } | null
  onStatusChange?: (status: MapboxMapStatus) => void
}) {
  if (!MAPBOX_ACCESS_TOKEN || !isMapboxConfigured()) return null

  const mapCenter = center ?? LAGOS_CENTER
  const mapZoom = zoom
  const positions = profiles.flatMap((profile) => {
    const position = geoPosition(profile)
    return position ? [[position.lng, position.lat] as [number, number]] : []
  })
  if (userLocation) positions.push([userLocation.longitude, userLocation.latitude])

  let bounds: [[number, number], [number, number]] | undefined
  if (positions.length > 0) {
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
        onLoad={() => onStatusChange?.('ready')}
        onError={(event) => onStatusChange?.(getMapboxErrorStatus(event))}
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
        <FitMapToProfiles bounds={bounds} />
        <NavigationControl position="top-right" showCompass={false} />
        {userLocation && (
          <Marker longitude={userLocation.longitude} latitude={userLocation.latitude} anchor="center">
            <span className="relative flex size-5 items-center justify-center" aria-hidden="true">
              <span className="absolute size-5 animate-ping rounded-full bg-primary-500/30" />
              <span className="relative size-3 rounded-full border-2 border-white bg-primary-600 shadow-float" />
            </span>
          </Marker>
        )}
        <MapboxProfileMarkers profiles={profiles} />
      </MapboxMap>
    </div>
  )
}
