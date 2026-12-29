import type { QueryClient } from '@tanstack/react-query'
import { DEFAULT_FILTERS, getDiscoveryFeed, getOwnProfile } from './api/profiles'
import type { OwnProfile } from './api/types'
import { searchLocations, type CurrentLocation } from './location'

const FALLBACK_MAP_CENTER: [number, number] = [9.076, 7.398]
const AUTHENTICATED_HOME_FILTERS = { ...DEFAULT_FILTERS, maxDistanceKm: 200 }

export function preloadPrimaryPageChunks(): void {
  void Promise.allSettled([
    import('@/features/discovery/pages/discover-page'),
    import('@/features/status/pages/status-page'),
    import('@/features/livestream/pages/livestreams-page'),
    import('@/features/messages/pages/messages-inbox-page'),
    import('@/features/wallet/pages/wallet-page'),
  ])
}

export function preloadAuthenticatedHome(
  queryClient: QueryClient,
  location?: CurrentLocation | null,
  prefetchDiscovery = true,
): void {
  preloadPrimaryPageChunks()
  if (!prefetchDiscovery) {
    void queryClient.prefetchQuery({
      queryKey: ['own-profile'],
      queryFn: getOwnProfile,
      staleTime: 30_000,
    })
    return
  }
  void queryClient
    .prefetchQuery({
      queryKey: ['own-profile'],
      queryFn: getOwnProfile,
      staleTime: 30_000,
    })
    .then(async () => {
      const profile = queryClient.getQueryData<OwnProfile>(['own-profile'])
      let origin: { latitude: number; longitude: number } | null = location
        ? { latitude: location.latitude, longitude: location.longitude }
        : profile?.latitude != null && profile.longitude != null
          ? { latitude: profile.latitude, longitude: profile.longitude }
          : null
      if (!origin && profile?.area.trim() && profile.area.trim().toLowerCase() !== 'nearby') {
        try {
          const area = (await searchLocations(profile.area))[0]
          if (area) {
            origin = {
              latitude: area.latitude,
              longitude: area.longitude,
            }
          }
        } catch {
          console.warn('Could not resolve the saved profile area for discovery.')
        }
      }
      const center = origin
        ? [origin.latitude, origin.longitude] as const
        : FALLBACK_MAP_CENTER

      return queryClient.prefetchQuery({
        queryKey: ['discover', AUTHENTICATED_HOME_FILTERS, center[0], center[1], false, 0],
        queryFn: () =>
          getDiscoveryFeed(
            AUTHENTICATED_HOME_FILTERS,
            0,
            origin ? { latitude: origin.latitude, longitude: origin.longitude } : undefined,
            false,
          ),
        staleTime: 20_000,
      })
    })
    .catch(() => {
      console.warn('Could not preload the initial discovery data.')
    })
}
