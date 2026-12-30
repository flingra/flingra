import { ApiError } from './types'

export const API_BASE_URL = import.meta.env.DEV
  ? ((import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || 'http://localhost:8000')
  : '/api'
let csrfToken: string | null = null
export const IDENTITY_VERIFICATION_REQUIRED_EVENT = 'flingra:identity-verification-required'
export const SESSION_INVALIDATED_EVENT = 'flingra:session-invalidated'
const MAX_NETWORK_RETRIES = 3
const NETWORK_RETRY_DELAYS_MS = [250, 500, 1_000]

function canReplayBody(body: BodyInit | null | undefined): boolean {
  if (body == null || typeof body === 'string') return true
  return (
    (typeof Blob !== 'undefined' && body instanceof Blob) ||
    (typeof FormData !== 'undefined' && body instanceof FormData) ||
    (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  )
}

export async function fetchWithNetworkRetry(url: string, init: RequestInit): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase()
  const headers = new Headers(init.headers)
  const idempotentMethod = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PUT'].includes(method)
  const canRetry = (idempotentMethod || Boolean(headers.get('Idempotency-Key')?.trim())) &&
    canReplayBody(init.body)

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetch(url, init)
    } catch (error) {
      if (
        attempt >= MAX_NETWORK_RETRIES ||
        !canRetry ||
        init.signal?.aborted ||
        !(error instanceof TypeError)
      ) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, NETWORK_RETRY_DELAYS_MS[attempt]))
    }
  }
}

export function csrfHeaders(): HeadersInit {
  if (csrfToken) return { 'X-CSRF-Token': csrfToken }
  const sameOriginToken = document.cookie
    .split('; ')
    .find((cookie) => cookie.startsWith('flingra_csrf='))
    ?.slice('flingra_csrf='.length)
  return sameOriginToken ? { 'X-CSRF-Token': decodeURIComponent(sameOriginToken) } : {}
}

export async function ensureCsrfHeaders(): Promise<HeadersInit> {
  const headers = csrfHeaders()
  if (Object.keys(headers).length > 0) return headers
  await apiRequest<unknown>('/auth/session')
  return csrfHeaders()
}

async function request<T>(baseUrl: string, path: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  const response = await fetchWithNetworkRetry(`${baseUrl}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  })
  const responseCsrfToken = response.headers.get('X-CSRF-Token')
  if (responseCsrfToken) csrfToken = responseCsrfToken
  if (response.status === 204) return undefined as T

  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('json')) {
    const description = contentType.toLowerCase().includes('text/html')
      ? 'The API returned an HTML page instead of JSON. Check the Vercel API routing and deployment settings.'
      : `The API returned an unexpected response (HTTP ${response.status}). Check the backend routing and deployment settings.`
    throw new ApiError('INVALID_API_RESPONSE', description)
  }

  if (!response.ok) {
    let body: { error?: { code?: string; message?: string } } | null
    try {
      body = (await response.json()) as { error?: { code?: string; message?: string } }
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new ApiError('INVALID_API_RESPONSE', 'The API returned invalid JSON. Check the backend routing and deployment settings.')
      }
      throw error
    }
    if (
      ['UNAUTHENTICATED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DELETION_PENDING'].includes(body?.error?.code ?? '')
      && typeof window !== 'undefined'
    ) {
      window.dispatchEvent(new Event(SESSION_INVALIDATED_EVENT))
    }
    if (
      body?.error?.code === 'IDENTITY_VERIFICATION_REQUIRED' &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(new Event(IDENTITY_VERIFICATION_REQUIRED_EVENT))
    }
    throw new ApiError(
      body?.error?.code ?? 'REQUEST_FAILED',
      body?.error?.code === 'IDENTITY_VERIFICATION_REQUIRED'
        ? 'Your identity verification has not been approved yet. Please complete verification to use this feature.'
        : body?.error?.message ?? 'The request could not be completed.',
    )
  }

  try {
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ApiError('INVALID_API_RESPONSE', 'The API returned invalid JSON. Check the backend routing and deployment settings.')
    }
    throw error
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!API_BASE_URL) {
    throw new ApiError('API_NOT_CONFIGURED', 'The frontend API URL is not configured.')
  }
  return request(API_BASE_URL, path, init)
}

export async function pollingApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!API_BASE_URL) {
    throw new ApiError('API_NOT_CONFIGURED', 'The frontend API URL is not configured.')
  }
  return request(pollingApiUrl(path), '', init)
}

export function pollingApiUrl(path: string): string {
  if (import.meta.env.DEV) return `${API_BASE_URL}${path}`

  const endpoint = new URL(path, window.location.origin)
  const proxyUrl = new URL('/api/polling', window.location.origin)
  proxyUrl.searchParams.set('path', endpoint.pathname)
  endpoint.searchParams.forEach((value, key) => proxyUrl.searchParams.append(key, value))
  return proxyUrl.toString()
}

export function apiUrl(path: string): string {
  if (!API_BASE_URL) {
    throw new ApiError('API_NOT_CONFIGURED', 'The frontend API URL is not configured.')
  }
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`
}

export function resolveMediaUrl(url: string): string {
  return url.startsWith('/media/') ? apiUrl(url) : url
}

export function mediaPath(url: string): string {
  if (API_BASE_URL && url.startsWith(`${API_BASE_URL}/media/`)) {
    return url.slice(API_BASE_URL.length)
  }
  return url
}

export async function uploadFile<T>(path: string, file: File): Promise<T> {
  const formData = new FormData()
  formData.append('file', file)
  return apiRequest<T>(path, {
    method: 'POST',
    headers: await ensureCsrfHeaders(),
    body: formData,
  })
}

export interface DirectVideoUploadIntent {
  mediaId: string
  uploadUrl: string
  apiKey: string
  signature: string
  params: Record<string, string>
}

export async function uploadLargeVideo<T>(
  file: File,
  purpose: 'profile' | 'post' | 'status',
): Promise<T> {
  const intent = await apiRequest<DirectVideoUploadIntent>('/media/direct-uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await ensureCsrfHeaders()) },
    body: JSON.stringify({
      purpose,
      contentType: file.type,
      sizeBytes: file.size,
    }),
  })
  const form = new FormData()
  form.append('file', file)
  form.append('api_key', intent.apiKey)
  form.append('signature', intent.signature)
  Object.entries(intent.params).forEach(([key, value]) => form.append(key, value))

  const response = await fetch(intent.uploadUrl, { method: 'POST', body: form })
  if (!response.ok) {
    throw new ApiError('MEDIA_UPLOAD_FAILED', 'Cloud media storage could not accept this video.')
  }
  return apiRequest<T>(`/media/direct-uploads/${encodeURIComponent(intent.mediaId)}/complete`, {
    method: 'POST',
    headers: await ensureCsrfHeaders(),
  })
}

export function delay<T>(value: T, ms = 500): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms))
}

export function fail(ms = 500): Promise<never> {
  return new Promise((_, reject) => setTimeout(reject, ms))
}
