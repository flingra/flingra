const POLLABLE_PATHS = [
  /^\/realtime\/events$/,
  /^\/discovery$/,
  /^\/discovery\/map$/,
  /^\/chat\/threads\/[A-Za-z0-9_-]+\/messages$/,
  /^\/calls\/incoming$/,
  /^\/calls\/[A-Za-z0-9_-]+$/,
  /^\/live-streams\/[A-Za-z0-9_-]+$/,
  /^\/live-streams\/[A-Za-z0-9_-]+\/(?:participants|viewers|messages|join-requests)$/,
  /^\/admin\/live-streams$/,
]
const POLLING_API_URL = (typeof process !== 'undefined' && process.env?.POLLING_API_URL) || 'https://flingra-r9e3.onrender.com'

function errorResponse(status, code, message) {
  return Response.json({ error: { code, message } }, { status })
}

export default {
  async fetch(request) {
    if (request.method !== 'GET') {
      return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Only polling reads are supported.')
    }

    const requestUrl = new URL(request.url)
    const path = requestUrl.searchParams.get('path')
    if (!path || !path.startsWith('/') || path.startsWith('//') || path.includes('?') || path.includes('#')) {
      return errorResponse(400, 'INVALID_POLLING_PATH', 'The polling path is invalid.')
    }
    if (!POLLABLE_PATHS.some((pattern) => pattern.test(path))) {
      return errorResponse(404, 'POLLING_ROUTE_NOT_FOUND', 'Polling route not found.')
    }

    let upstreamUrl
    try {
      const baseUrl = new URL(POLLING_API_URL)
      if (
        baseUrl.protocol !== 'https:'
        || baseUrl.username
        || baseUrl.password
        || baseUrl.pathname !== '/'
        || baseUrl.search
        || baseUrl.hash
      ) {
        return errorResponse(
          500,
          'POLLING_SERVICE_MISCONFIGURED',
          'The polling service URL must be an HTTPS base URL without an endpoint path.',
        )
      }
      upstreamUrl = new URL(path, baseUrl)
    } catch {
      return errorResponse(
        500,
        'POLLING_SERVICE_MISCONFIGURED',
        'The polling service URL is invalid.',
      )
    }

    requestUrl.searchParams.forEach((value, key) => {
      if (key !== 'path') upstreamUrl.searchParams.append(key, value)
    })

    const headers = new Headers({ Accept: request.headers.get('accept') ?? 'application/json' })
    for (const name of ['cookie', 'origin']) {
      const value = request.headers.get(name)
      if (value) headers.set(name, value)
    }

    let upstreamResponse
    try {
      upstreamResponse = await fetch(upstreamUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
      })
    } catch (error) {
      console.error(
        'Polling service request failed.',
        error instanceof Error ? error.name : 'UnknownError',
      )
      return errorResponse(502, 'POLLING_SERVICE_UNAVAILABLE', 'The polling service is unavailable.')
    }

    const responseHeaders = new Headers()
    for (const name of ['content-type', 'cache-control']) {
      const value = upstreamResponse.headers.get(name)
      if (value) responseHeaders.set(name, value)
    }
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    })
  },
}
