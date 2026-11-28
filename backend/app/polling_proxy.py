import logging
import re

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

from app.errors import ServiceUnavailable

logger = logging.getLogger("uvicorn.error")
router = APIRouter(prefix="/polling-proxy", tags=["polling"])

_POLLABLE_PATHS = (
    re.compile(r"/realtime/events"),
    re.compile(r"/discovery"),
    re.compile(r"/chat/threads/[A-Za-z0-9_-]+/messages"),
    re.compile(r"/calls/incoming"),
    re.compile(r"/calls/[A-Za-z0-9_-]+"),
    re.compile(r"/live-streams/[A-Za-z0-9_-]+"),
    re.compile(r"/live-streams/[A-Za-z0-9_-]+/(?:participants|viewers|messages|join-requests)"),
    re.compile(r"/admin/live-streams"),
)


@router.get("/{path:path}")
async def proxy_polling_get(request: Request, path: str) -> Response:
    route_path = f"/{path}"
    if not any(pattern.fullmatch(route_path) for pattern in _POLLABLE_PATHS):
        raise HTTPException(status_code=404, detail="Polling route not found.")

    upstream_url = request.app.state.settings.polling_server_url
    client: httpx.AsyncClient | None = request.app.state.polling_http_client
    if not upstream_url or client is None:
        raise ServiceUnavailable("The polling service is not configured.")

    headers = {"Accept": "application/json"}
    cookie = request.headers.get("cookie")
    if cookie:
        headers["Cookie"] = cookie

    try:
        upstream_response = await client.get(
            f"{upstream_url.rstrip('/')}{route_path}",
            params=list(request.query_params.multi_items()),
            headers=headers,
        )
    except httpx.HTTPError as exc:
        logger.warning("Polling service request failed (%s).", type(exc).__name__)
        raise ServiceUnavailable("The polling service is unavailable.") from exc

    response_headers = {
        name: upstream_response.headers[name]
        for name in ("content-type", "cache-control")
        if name in upstream_response.headers
    }
    return Response(
        content=upstream_response.content,
        status_code=upstream_response.status_code,
        headers=response_headers,
    )
