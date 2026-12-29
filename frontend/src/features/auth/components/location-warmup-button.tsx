import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { prefetchCurrentLocation } from '@/lib/location'

export function LocationWarmupButton() {
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function prepareLocation() {
    setLoading(true)
    setMessage(null)
    try {
      await prefetchCurrentLocation()
      setMessage('Location ready. Nearby discovery will be prepared after you continue.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Location is unavailable. You can choose an area later.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Button type="button" variant="secondary" onClick={() => void prepareLocation()} loading={loading}>
        Prepare discovery with my location
      </Button>
      <p className="text-center text-xs text-ink-500">
        Optional. Your browser asks permission; exact coordinates are not shown on your profile.
      </p>
      {message && <p className="text-center text-xs text-ink-600" role="status">{message}</p>}
    </div>
  )
}
