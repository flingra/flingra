import {
  API_BASE_URL,
  apiRequest,
  ensureCsrfHeaders,
  pollingApiRequest,
} from './client'
import { useSyncExternalStore } from 'react'

export type RealtimeConnectionState = 'connecting' | 'connected' | 'fallback'

let realtimeConnectionState: RealtimeConnectionState = 'fallback'
const realtimeConnectionListeners = new Set<() => void>()

function subscribeRealtimeConnection(listener: () => void) {
  realtimeConnectionListeners.add(listener)
  return () => realtimeConnectionListeners.delete(listener)
}

export function setRealtimeConnectionState(nextState: RealtimeConnectionState) {
  if (realtimeConnectionState === nextState) return
  realtimeConnectionState = nextState
  for (const listener of realtimeConnectionListeners) listener()
}

export function getRealtimeConnectionState() {
  return realtimeConnectionState
}

export function useRealtimeConnectionState() {
  return useSyncExternalStore(
    subscribeRealtimeConnection,
    getRealtimeConnectionState,
    getRealtimeConnectionState,
  )
}

export function realtimeFallbackRefetchInterval(baseInterval: number): number | false {
  if (document.hidden || realtimeConnectionState === 'connected') return false
  const jitter = 0.9 + (Math.random() * 0.2)
  return Math.round(baseInterval * jitter)
}

export function useRealtimeFallbackRefetchInterval(baseInterval: number): number | false {
  useRealtimeConnectionState()
  return realtimeFallbackRefetchInterval(baseInterval)
}

export interface RealtimeEvent {
  id: number
  type: string
  data: Record<string, unknown>
}

export interface RealtimeEventBatch {
  events: RealtimeEvent[]
  cursor: number
}

interface RealtimeWebSocketTicket {
  ticket: string
  expiresIn: number
}

export async function listRealtimeEvents(after?: number): Promise<RealtimeEventBatch> {
  const query = after === undefined ? '' : `?after=${after}`
  return pollingApiRequest<RealtimeEventBatch>(`/realtime/events${query}`)
}

export async function getRealtimeEventCursor(): Promise<number> {
  const batch = await apiRequest<RealtimeEventBatch>('/realtime/events')
  return batch.cursor
}

export async function createRealtimeWebSocketTicket(): Promise<string> {
  const result = await apiRequest<RealtimeWebSocketTicket>('/realtime/ws-ticket', {
    method: 'POST',
    headers: await ensureCsrfHeaders(),
  })
  return result.ticket
}

export function realtimeWebSocketUrl(after?: number): string {
  const configuredBase = import.meta.env.VITE_API_WS_URL as string | undefined
  const baseUrl = configuredBase || (import.meta.env.DEV ? API_BASE_URL : 'https://flingra.onrender.com')
  const url = new URL(baseUrl)
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error('VITE_API_WS_URL must be an HTTPS backend origin without a path.')
  }
  if (url.protocol === 'https:') url.protocol = 'wss:'
  else if (url.protocol === 'http:' && import.meta.env.DEV) url.protocol = 'ws:'
  if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
    throw new Error('Realtime WebSockets require HTTPS in production.')
  }
  url.pathname = '/realtime/ws'
  if (after !== undefined) url.searchParams.set('after', String(after))
  return url.toString()
}

export function realtimeWebSocketProtocols(ticket: string): string[] {
  return ['flingra.realtime.v1', `ticket.${ticket}`]
}
