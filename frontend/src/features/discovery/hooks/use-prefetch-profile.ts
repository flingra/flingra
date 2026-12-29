import { useCallback, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { getDiscoverableProfile } from '@/lib/api/profiles'

export function usePrefetchProfile(profileId: string) {
  const queryClient = useQueryClient()
  const hoverTimer = useRef<number | undefined>(undefined)
  const prefetch = useCallback(() => {
    void queryClient.prefetchQuery({
      queryKey: ['profile', profileId],
      queryFn: () => getDiscoverableProfile(profileId),
      staleTime: 30_000,
    })
  }, [profileId, queryClient])
  const cancelHoverPrefetch = useCallback(() => {
    if (hoverTimer.current !== undefined) {
      window.clearTimeout(hoverTimer.current)
      hoverTimer.current = undefined
    }
  }, [])

  useEffect(() => cancelHoverPrefetch, [cancelHoverPrefetch, prefetch])

  return {
    onMouseEnter() {
      cancelHoverPrefetch()
      hoverTimer.current = window.setTimeout(prefetch, 120)
    },
    onMouseLeave: cancelHoverPrefetch,
    onFocus() {
      cancelHoverPrefetch()
      prefetch()
    },
  }
}
