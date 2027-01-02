import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleAlert, WifiOff } from 'lucide-react'
import { API_BASE_URL, fetchWithNetworkRetry } from '@/lib/api/client'

const HEALTH_CHECK_INTERVAL_MS = 8_000
const HEALTH_CHECK_TIMEOUT_MS = 10_000
const FAILURES_BEFORE_BLOCKING = 3
const SUCCESSES_BEFORE_RECOVERY = 2

export function NetworkStatusMonitor() {
  const [unavailable, setUnavailable] = useState(() => !navigator.onLine)
  const [browserOffline, setBrowserOffline] = useState(() => !navigator.onLine)
  const dialogRef = useRef<HTMLDivElement>(null)
  const unavailableRef = useRef(unavailable)
  const failureCountRef = useRef(0)
  const successCountRef = useRef(0)
  const checkingRef = useRef(false)

  useEffect(() => {
    let active = true

    const markUnavailable = (offline: boolean) => {
      if (!active) return
      unavailableRef.current = true
      setUnavailable(true)
      setBrowserOffline(offline)
      successCountRef.current = 0
    }

    const checkConnection = async () => {
      if (!active || checkingRef.current) return
      if (!navigator.onLine) {
        markUnavailable(true)
        return
      }

      checkingRef.current = true
      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), HEALTH_CHECK_TIMEOUT_MS)

      try {
        const response = await fetchWithNetworkRetry(`${API_BASE_URL}/health/live`, {
          method: 'GET',
          cache: 'no-store',
          credentials: 'omit',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(`Health check failed with HTTP ${response.status}.`)

        failureCountRef.current = 0
        if (unavailableRef.current) {
          successCountRef.current += 1
          if (successCountRef.current >= SUCCESSES_BEFORE_RECOVERY) {
            unavailableRef.current = false
            setUnavailable(false)
            setBrowserOffline(false)
            successCountRef.current = 0
          }
        }
      } catch {
        successCountRef.current = 0
        failureCountRef.current += 1
        if (failureCountRef.current >= FAILURES_BEFORE_BLOCKING) {
          markUnavailable(false)
        }
      } finally {
        window.clearTimeout(timeout)
        checkingRef.current = false
      }
    }

    const handleOffline = () => {
      failureCountRef.current = FAILURES_BEFORE_BLOCKING
      markUnavailable(true)
    }
    const handleOnline = () => {
      setBrowserOffline(false)
      void checkConnection()
    }

    void checkConnection()
    const interval = window.setInterval(() => void checkConnection(), HEALTH_CHECK_INTERVAL_MS)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)

    return () => {
      active = false
      window.clearInterval(interval)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
    }
  }, [])

  useEffect(() => {
    if (!unavailable) return

    const root = document.getElementById('root')
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    root?.setAttribute('inert', '')
    dialogRef.current?.focus()

    const handleReloadShortcut = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if (
        key === 'f5' ||
        ((event.ctrlKey || event.metaKey) && key === 'r')
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }

    window.addEventListener('keydown', handleReloadShortcut, true)
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => {
      root?.removeAttribute('inert')
      if (previousFocus?.isConnected) previousFocus.focus()
      window.removeEventListener('keydown', handleReloadShortcut, true)
      window.removeEventListener('beforeunload', warnBeforeUnload)
    }
  }, [unavailable])

  if (!unavailable) return null

  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="network-status-title"
      aria-describedby="network-status-description"
      tabIndex={-1}
      ref={dialogRef}
      className="fixed inset-0 z-[100] flex min-h-dvh items-center justify-center bg-ink-900/90 px-6 py-10 text-center text-white backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-3xl border border-white/15 bg-white p-8 text-ink-900 shadow-float sm:p-10">
        <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-primary-50 text-primary-600">
          {browserOffline
            ? <WifiOff className="size-8" aria-hidden="true" />
            : <CircleAlert className="size-8" aria-hidden="true" />}
        </div>
        <h1 id="network-status-title" className="mt-6 text-xl font-bold">
          {browserOffline ? "You're offline" : 'Flingra is temporarily unavailable'}
        </h1>
        <p id="network-status-description" className="mt-3 text-sm leading-6 text-ink-500">
          {browserOffline
            ? 'Your device reports that it is offline. Your current screen is being kept open.'
            : "We can't reach Flingra right now. This may be a temporary service issue or a network interruption. Your current screen is being kept open."}
        </p>
        <p className="mt-5 text-xs leading-5 text-ink-400">
          Keep this tab open. Refreshing during a connection interruption may interrupt an action in progress.
        </p>
      </div>
    </div>,
    document.body,
  )
}
