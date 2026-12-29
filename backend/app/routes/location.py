from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Hashable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from enum import Enum
from typing import Annotated, Any, Generic, Literal, TypeVar

import httpx
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict

from app.config import Settings
from app.errors import ServiceUnavailable
from app.routes.auth import CurrentAccount, get_app_settings

router = APIRouter(prefix="/location", tags=["location"])

NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse"
PHOTON_SEARCH_URL = "https://photon.komoot.io/api"
MAPBOX_FORWARD_URL = "https://api.mapbox.com/search/geocode/v6/forward"
MAPBOX_REVERSE_URL = "https://api.mapbox.com/search/geocode/v6/reverse"
OPENCAGE_REVERSE_URL = "https://api.opencagedata.com/geocode/v1/json"

# Override via Settings.nominatim_user_agent (include a real contact email in production).
DEFAULT_NOMINATIM_USER_AGENT = "Flingra/1.0 (+https://dev.flingra.com)"

# Nigeria rough bounding box for Photon: min_lon,min_lat,max_lon,max_lat.
NIGERIA_BBOX = "2.65,4.20,14.70,13.95"
SEARCH_RESULT_LIMIT = 15

SEARCH_CACHE_TTL_S = 10 * 60
EMPTY_SEARCH_CACHE_TTL_S = 2 * 60
REVERSE_CACHE_TTL_S = 60 * 60
EMPTY_REVERSE_CACHE_TTL_S = 15 * 60
SEARCH_CACHE_MAX_ENTRIES = 2048
REVERSE_CACHE_MAX_ENTRIES = 4096

SEARCH_TIMEOUT = httpx.Timeout(connect=2.0, read=4.0, write=2.0, pool=1.0)
REVERSE_TIMEOUT = httpx.Timeout(connect=1.5, read=3.0, write=1.5, pool=1.0)
NOMINATIM_MIN_INTERVAL_S = 1.1

_MIN_COOLDOWN_S = 1.0
_MAX_COOLDOWN_S = 120.0
_DEFAULT_429_COOLDOWN_S = 30.0
_DEFAULT_503_COOLDOWN_S = 10.0

_SENSITIVE_QUERY_RE = re.compile(
    r"((?:[?&]|%3f|%26)(?:key|api_key|apikey|token|access_token)(?:=|%3d))"
    r"(?:(?!%26)[^&\s\"'\]\),};])+",
    re.IGNORECASE,
)
_TRAILING_COMMA_NIGERIA_RE = re.compile(r"(?:\s*,\s*nigeria)+\s*$", re.IGNORECASE)
_WHOLE_WORD_NIGERIA_RE = re.compile(r"\bnigeria\b", re.IGNORECASE)
_MULTI_SEP_RE = re.compile(r"[\s,]+")
_POSTAL_CODE_RE = re.compile(r"^\d{4,6}$")

logger = logging.getLogger(__name__)

_T = TypeVar("_T")
_V = TypeVar("_V")
_MISS: Any = object()


# --------------------------------------------------------------------------- #
# Logging redaction & HTTP client lifecycle
# --------------------------------------------------------------------------- #


def _redact_secrets(text: str) -> str:
    return _SENSITIVE_QUERY_RE.sub(r"\1REDACTED", text)


class RedactAPIKeyFilter(logging.Filter):
    """Redact sensitive query-string credentials from log messages."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:
            return True
        redacted = _redact_secrets(message)
        if redacted != message:
            record.msg = redacted
            record.args = ()
        if isinstance(record.exc_text, str):
            record.exc_text = _redact_secrets(record.exc_text)
        return True


def _attach_filter_once(target: logging.Logger | logging.Handler) -> None:
    if not any(isinstance(existing, RedactAPIKeyFilter) for existing in target.filters):
        target.addFilter(RedactAPIKeyFilter())


def install_log_redaction() -> None:
    """Attach API-key redaction to root handlers and HTTP/access loggers.

    Call this *after* logging.config.dictConfig(...) during app startup so
    reconfigured handlers and loggers keep the filter.
    """
    for handler in logging.getLogger().handlers:
        _attach_filter_once(handler)
    for logger_name in ("httpx", "httpcore", "uvicorn.access"):
        target_logger = logging.getLogger(logger_name)
        _attach_filter_once(target_logger)
        for handler in target_logger.handlers:
            _attach_filter_once(handler)


def create_location_http_client() -> httpx.AsyncClient:
    """Create the shared HTTP client for outbound geocoding requests."""
    return httpx.AsyncClient(
        limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        timeout=SEARCH_TIMEOUT,
        follow_redirects=False,
    )


@asynccontextmanager
async def location_lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Standalone lifespan helper; compose into your app's main lifespan."""
    install_log_redaction()
    async with create_location_http_client() as client:
        app.state.location_http_client = client
        try:
            yield
        finally:
            app.state.location_http_client = None


def get_http_client(request: Request) -> httpx.AsyncClient:
    client = getattr(request.app.state, "location_http_client", None)
    if not isinstance(client, httpx.AsyncClient):
        raise RuntimeError(
            "app.state.location_http_client is not initialized. "
            "Wire create_location_http_client() into your FastAPI lifespan."
        )
    return client


# --------------------------------------------------------------------------- #
# Response models
# --------------------------------------------------------------------------- #


class LocationResult(BaseModel):
    model_config = ConfigDict(frozen=True)

    name: str
    area: str
    latitude: float
    longitude: float
    source: Literal["mapbox", "openstreetmap"]


class LocationSearchResponse(BaseModel):
    results: list[LocationResult]


class ReverseGeocodeResponse(BaseModel):
    area: str | None


# --------------------------------------------------------------------------- #
# In-memory TTL/LRU cache, single-flight coalescing & provider cooldowns
# --------------------------------------------------------------------------- #


class _TTLCache(Generic[_V]):
    """Per-process TTL/LRU cache that purges expired entries before LRU eviction."""

    def __init__(self, *, max_entries: int, ttl_seconds: float) -> None:
        self._items: OrderedDict[Hashable, tuple[float, _V]] = OrderedDict()
        self._max_entries = max_entries
        self._ttl = ttl_seconds

    def get(self, key: Hashable) -> Any:
        entry = self._items.get(key)
        if entry is None:
            return _MISS
        expires_at, value = entry
        if expires_at <= time.monotonic():
            del self._items[key]
            return _MISS
        self._items.move_to_end(key)
        return value

    def set(
        self,
        key: Hashable,
        value: _V,
        *,
        ttl_seconds: float | None = None,
    ) -> None:
        if self._max_entries <= 0:
            return
        ttl = self._ttl if ttl_seconds is None else ttl_seconds
        if ttl <= 0:
            self._items.pop(key, None)
            return
        now = time.monotonic()
        self._items[key] = (now + ttl, value)
        self._items.move_to_end(key)
        if len(self._items) > self._max_entries:
            expired_keys = [
                k for k, (expires_at, _) in self._items.items() if expires_at <= now
            ]
            for expired_key in expired_keys:
                del self._items[expired_key]
        while len(self._items) > self._max_entries:
            self._items.popitem(last=False)


class _SingleFlight:
    """Coalesce concurrent in-process lookups sharing the same key."""

    def __init__(self) -> None:
        self._inflight: dict[Hashable, asyncio.Task[Any]] = {}

    async def run(self, key: Hashable, factory: Callable[[], Awaitable[_T]]) -> _T:
        task = self._inflight.get(key)
        if task is None:
            async def run_factory() -> _T:
                return await factory()

            task = asyncio.create_task(run_factory())
            self._inflight[key] = task

            def _cleanup(finished: asyncio.Task[Any]) -> None:
                if self._inflight.get(key) is finished:
                    del self._inflight[key]
                # Consume exceptions if every caller cancelled before completion.
                if not finished.cancelled():
                    finished.exception()

            task.add_done_callback(_cleanup)
        # Shield so one caller disconnecting doesn't cancel other waiters.
        return await asyncio.shield(task)


class _ProviderCooldowns:
    """Track per-provider cooldown deadlines after HTTP 429/503 responses."""

    def __init__(self) -> None:
        self._until: dict[str, float] = {}

    def is_active(self, provider: str) -> bool:
        deadline = self._until.get(provider)
        if deadline is None:
            return False
        if time.monotonic() >= deadline:
            del self._until[provider]
            return False
        return True

    def trip(self, provider: str, duration_s: float) -> None:
        deadline = time.monotonic() + duration_s
        if deadline > self._until.get(provider, 0.0):
            self._until[provider] = deadline


class _NominatimRequestGate:
    def __init__(self, *, min_interval_s: float = NOMINATIM_MIN_INTERVAL_S) -> None:
        self._min_interval_s = min_interval_s
        self._next_allowed_at = 0.0
        self._lock = asyncio.Lock()

    @asynccontextmanager
    async def slot(self) -> AsyncIterator[None]:
        async with self._lock:
            delay = self._next_allowed_at - time.monotonic()
            if delay > 0:
                await asyncio.sleep(delay)
            self._next_allowed_at = time.monotonic() + self._min_interval_s
            yield


_search_cache: _TTLCache[tuple[LocationResult, ...]] = _TTLCache(
    max_entries=SEARCH_CACHE_MAX_ENTRIES,
    ttl_seconds=SEARCH_CACHE_TTL_S,
)
_reverse_cache: _TTLCache[str | None] = _TTLCache(
    max_entries=REVERSE_CACHE_MAX_ENTRIES,
    ttl_seconds=REVERSE_CACHE_TTL_S,
)
_search_flight = _SingleFlight()
_reverse_flight = _SingleFlight()
_cooldowns = _ProviderCooldowns()
_nominatim_request_gate = _NominatimRequestGate()


# --------------------------------------------------------------------------- #
# HTTP & parsing helpers
# --------------------------------------------------------------------------- #


@dataclass(frozen=True, slots=True)
class _FetchResult:
    ok: bool
    payload: Any = None


class _PlaceStatus(Enum):
    RESOLVED = "resolved"
    OUTSIDE_COUNTRY = "outside_country"
    UNRESOLVED = "unresolved"


def _nominatim_user_agent(settings: Settings) -> str:
    configured = getattr(settings, "nominatim_user_agent", None)
    if isinstance(configured, str) and configured.strip():
        return configured.strip()
    return DEFAULT_NOMINATIM_USER_AGENT


def _parse_retry_after(header_value: str | None, *, default_seconds: float) -> float:
    if not header_value:
        return default_seconds
    raw = header_value.strip()
    try:
        seconds = float(raw)
    except ValueError:
        try:
            target = parsedate_to_datetime(raw)
        except (TypeError, ValueError):
            return default_seconds
        if target.tzinfo is None:
            target = target.replace(tzinfo=timezone.utc)
        seconds = (target - datetime.now(timezone.utc)).total_seconds()
    if not math.isfinite(seconds):
        return default_seconds
    return min(max(seconds, _MIN_COOLDOWN_S), _MAX_COOLDOWN_S)


async def _provider_json(
    client: httpx.AsyncClient,
    url: str,
    *,
    provider: str,
    service: str,
    timeout: httpx.Timeout,
    params: dict[str, str | int | float],
    headers: dict[str, str] | None = None,
) -> _FetchResult:
    if _cooldowns.is_active(provider):
        return _FetchResult(ok=False)
    async def request_response() -> httpx.Response | None:
        try:
            response = await client.get(url, params=params, headers=headers, timeout=timeout)
            response.raise_for_status()
            return response
        except httpx.HTTPStatusError as exc:
            status_code = exc.response.status_code
            if status_code in (429, 503):
                default_s = (
                    _DEFAULT_429_COOLDOWN_S
                    if status_code == 429
                    else _DEFAULT_503_COOLDOWN_S
                )
                delay = _parse_retry_after(
                    exc.response.headers.get("Retry-After"),
                    default_seconds=default_s,
                )
                _cooldowns.trip(provider, delay)
                logger.warning(
                    "%s returned HTTP %d; cooling down for %.1fs.",
                    service,
                    status_code,
                    delay,
                )
            else:
                logger.warning("%s returned HTTP %d.", service, status_code)
            return None
        except httpx.HTTPError as exc:
            # Log only the exception class so query credentials are never emitted.
            logger.warning("%s failed (%s).", service, type(exc).__name__)
            return None

    if provider == "nominatim":
        async with _nominatim_request_gate.slot():
            if _cooldowns.is_active(provider):
                return _FetchResult(ok=False)
            response = await request_response()
    else:
        response = await request_response()
    if response is None:
        return _FetchResult(ok=False)
    try:
        return _FetchResult(ok=True, payload=response.json())
    except ValueError:
        logger.warning("%s returned invalid JSON.", service)
        return _FetchResult(ok=False)


def _coordinates(latitude: object, longitude: object) -> tuple[float, float] | None:
    if isinstance(latitude, bool) or isinstance(longitude, bool):
        return None
    if not isinstance(latitude, (str, int, float)) or not isinstance(
        longitude, (str, int, float)
    ):
        return None
    try:
        lat = float(latitude)
        lon = float(longitude)
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None
    return _round_coord(lat, 6), _round_coord(lon, 6)


def _round_coord(value: float, digits: int) -> float:
    rounded = round(value, digits)
    return 0.0 if rounded == 0.0 else rounded


def _first_string(mapping: dict[str, Any], *keys: str) -> str | None:
    for key in keys:
        value = mapping.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _dedupe_join(parts: list[str]) -> str:
    seen: set[str] = set()
    unique: list[str] = []
    for part in parts:
        cleaned = part.strip()
        if not cleaned:
            continue
        key = cleaned.casefold()
        if key in seen:
            continue
        seen.add(key)
        unique.append(cleaned)
    return ", ".join(unique)


def _build_search_query_and_key(text: str) -> tuple[str, str]:
    without_country = _TRAILING_COMMA_NIGERIA_RE.sub("", text).strip(" ,")
    if len(without_country) >= 2 and without_country.casefold() != text.casefold():
        search_query = f"{without_country}, Nigeria"
        cache_key = _MULTI_SEP_RE.sub(" ", without_country).strip().casefold()
    elif _WHOLE_WORD_NIGERIA_RE.search(text):
        # Preserve entities like "Radio Nigeria" or "Central Bank of Nigeria".
        search_query = text
        cache_key = _MULTI_SEP_RE.sub(" ", text).strip().casefold()
    else:
        # Handles non-country matches like "Nigerian Law School" that contain "nigeria".
        search_query = f"{text}, Nigeria"
        cache_key = _MULTI_SEP_RE.sub(" ", text).strip().casefold()
    return search_query, cache_key


def _is_nigeria(mapping: dict[str, Any]) -> bool | None:
    country_code = mapping.get("country_code")
    if not isinstance(country_code, str) or not country_code.strip():
        country_code = mapping.get("countrycode")
    if isinstance(country_code, str) and country_code.strip():
        return country_code.strip().casefold() == "ng"
    country = mapping.get("country")
    if isinstance(country, str) and country.strip():
        return country.strip().casefold() == "nigeria"
    return None


def _fallback_area_from_text(text: object) -> str | None:
    if not isinstance(text, str) or not text.strip():
        return None
    parts = [part.strip() for part in text.split(",") if part.strip()]
    country_index = next(
        (
            index
            for index, part in enumerate(parts)
            if part.casefold() in {"nigeria", "ng"}
        ),
        len(parts),
    )
    useful_parts = [
        part
        for part in parts[:country_index]
        if not _POSTAL_CODE_RE.fullmatch(part)
    ]
    if not useful_parts:
        return None
    return useful_parts[-2] if len(useful_parts) >= 2 else useful_parts[0]


def _format_area(
    primary: str | None,
    *,
    city: str | None,
    state: str | None,
    county: str | None,
) -> str | None:
    if not primary:
        return None
    # Prefer city-level locality, then state, and only use LGA/county if neither exists.
    suffix = city or state or county
    if suffix and primary.casefold() != suffix.casefold():
        return f"{primary}, {suffix}"
    return primary


def _place_area(
    components: object,
    *,
    fallback_text: object = None,
) -> tuple[_PlaceStatus, str | None]:
    if not isinstance(components, dict):
        return _PlaceStatus.UNRESOLVED, None
    in_nigeria = _is_nigeria(components)
    if in_nigeria is False:
        return _PlaceStatus.OUTSIDE_COUNTRY, None
    if in_nigeria is None:
        return _PlaceStatus.UNRESOLVED, None

    primary = _first_string(
        components,
        "quarter",
        "neighbourhood",
        "neighborhood",
        "suburb",
        "city_district",
        "town",
        "city",
        "village",
        "municipality",
        "county",
        "state_district",
        "state",
    )
    if primary is None:
        primary = _fallback_area_from_text(fallback_text)

    area = _format_area(
        primary,
        city=_first_string(components, "city", "town", "village", "municipality"),
        state=_first_string(components, "state", "state_district"),
        county=_first_string(components, "county"),
    )
    if area is None:
        return _PlaceStatus.UNRESOLVED, None
    return _PlaceStatus.RESOLVED, area


def _parse_nominatim_results(payload: list[Any]) -> list[LocationResult]:
    results: list[LocationResult] = []
    seen: set[tuple[str, float, float]] = set()
    for item in payload:
        if not isinstance(item, dict):
            continue
        coordinates = _coordinates(item.get("lat"), item.get("lon"))
        raw_name = item.get("display_name")
        if coordinates is None or not isinstance(raw_name, str) or not raw_name.strip():
            continue
        address = item.get("address")
        if not isinstance(address, dict) or _is_nigeria(address) is not True:
            continue

        name = raw_name.strip()
        primary = _first_string(
            address,
            "quarter",
            "neighbourhood",
            "neighborhood",
            "suburb",
            "city_district",
            "town",
            "city",
            "village",
            "municipality",
            "road",
            "amenity",
            "building",
            "park",
            "shop",
            "county",
            "state_district",
            "state",
        )
        area = _format_area(
            primary,
            city=_first_string(address, "city", "town", "village", "municipality"),
            state=_first_string(address, "state", "state_district"),
            county=_first_string(address, "county"),
        )
        if area is None:
            area = _fallback_area_from_text(name) or name

        dedupe_key = (name.casefold(), round(coordinates[0], 4), round(coordinates[1], 4))
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        results.append(
            LocationResult(
                name=name,
                area=area,
                latitude=coordinates[0],
                longitude=coordinates[1],
                source="openstreetmap",
            )
        )
        if len(results) >= SEARCH_RESULT_LIMIT:
            break
    return results


def _parse_photon_results(features: list[Any]) -> list[LocationResult]:
    results: list[LocationResult] = []
    seen: set[tuple[str, float, float]] = set()
    for feature in features:
        if not isinstance(feature, dict):
            continue
        properties = feature.get("properties")
        geometry = feature.get("geometry")
        if not isinstance(properties, dict) or not isinstance(geometry, dict):
            continue
        if geometry.get("type") != "Point":
            continue
        if _is_nigeria(properties) is not True:
            continue
        coordinates = geometry.get("coordinates")
        if not isinstance(coordinates, list) or len(coordinates) < 2:
            continue
        position = _coordinates(coordinates[1], coordinates[0])
        if position is None:
            continue

        name_parts = [
            properties[key]
            for key in (
                "name",
                "street",
                "district",
                "suburb",
                "neighbourhood",
                "neighborhood",
                "city",
                "county",
                "state",
                "country",
            )
            if isinstance(properties.get(key), str)
        ]
        display_name = _dedupe_join(name_parts)
        if not display_name:
            continue

        primary = _first_string(
            properties,
            "district",
            "suburb",
            "neighbourhood",
            "neighborhood",
            "name",
            "city",
            "county",
            "state",
        )
        area = _format_area(
            primary,
            city=_first_string(properties, "city"),
            state=_first_string(properties, "state"),
            county=_first_string(properties, "county"),
        )
        if area is None:
            area = display_name

        dedupe_key = (
            display_name.casefold(),
            round(position[0], 4),
            round(position[1], 4),
        )
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        results.append(
            LocationResult(
                name=display_name,
                area=area,
                latitude=position[0],
                longitude=position[1],
                source="openstreetmap",
            )
        )
        if len(results) >= SEARCH_RESULT_LIMIT:
            break
    return results


def _mapbox_context_components(context: object) -> dict[str, Any]:
    if not isinstance(context, dict):
        return {}
    components: dict[str, Any] = {}
    country = context.get("country")
    if isinstance(country, dict):
        components["country"] = country.get("name")
        components["country_code"] = country.get("country_code")
    for source, targets in (
        ("neighborhood", ("neighbourhood", "neighborhood", "suburb")),
        ("locality", ("city_district",)),
        ("place", ("city", "town")),
        ("district", ("county",)),
        ("region", ("state", "state_district")),
    ):
        entry = context.get(source)
        name = entry.get("name") if isinstance(entry, dict) else None
        if isinstance(name, str) and name.strip():
            for target in targets:
                components[target] = name
    return components


def _parse_mapbox_results(features: list[Any]) -> list[LocationResult]:
    results: list[LocationResult] = []
    seen: set[tuple[str, float, float]] = set()
    for feature in features:
        if not isinstance(feature, dict):
            continue
        properties = feature.get("properties")
        geometry = feature.get("geometry")
        if not isinstance(properties, dict) or not isinstance(geometry, dict):
            continue
        if geometry.get("type") != "Point":
            continue
        coordinates = geometry.get("coordinates")
        if not isinstance(coordinates, list) or len(coordinates) < 2:
            continue
        position = _coordinates(coordinates[1], coordinates[0])
        if position is None:
            continue

        components = _mapbox_context_components(properties.get("context"))
        if _is_nigeria(components) is not True:
            continue
        preferred_name = _first_string(properties, "name_preferred", "name")
        place_formatted = _first_string(properties, "place_formatted")
        name = _first_string(properties, "full_address") or _dedupe_join(
            [part for part in (preferred_name, place_formatted) if part]
        )
        if not name:
            continue
        status, area = _place_area(components, fallback_text=name)
        if status is _PlaceStatus.OUTSIDE_COUNTRY:
            continue
        area = area or _fallback_area_from_text(name) or name

        dedupe_key = (name.casefold(), round(position[0], 4), round(position[1], 4))
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        results.append(
            LocationResult(
                name=name,
                area=area,
                latitude=position[0],
                longitude=position[1],
                source="mapbox",
            )
        )
        if len(results) >= 10:
            break
    return results


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #


@router.get("/search", response_model=LocationSearchResponse)
async def search_locations(
    _: CurrentAccount,
    settings: Annotated[Settings, Depends(get_app_settings)],
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    q: str = Query(min_length=2, max_length=120),
) -> LocationSearchResponse:
    """Search Nigerian places using Mapbox, with OpenStreetMap fallbacks."""
    text = " ".join(q.split())
    if len(text.strip(" ,")) < 2:
        return LocationSearchResponse(results=[])

    search_query, cache_key = _build_search_query_and_key(text)
    cached = _search_cache.get(cache_key)
    if cached is not _MISS:
        return LocationSearchResponse(results=list(cached))

    async def _load() -> tuple[LocationResult, ...]:
        hit = _search_cache.get(cache_key)
        if hit is not _MISS:
            return hit

        headers = {"User-Agent": _nominatim_user_agent(settings)}
        mapbox_token = (
            settings.mapbox_geocoding_token.get_secret_value().strip()
            if settings.mapbox_geocoding_token is not None
            else ""
        )
        mapbox_ok = False
        mapbox_attempted = bool(mapbox_token)
        if mapbox_token:
            mapbox_res = await _provider_json(
                client,
                MAPBOX_FORWARD_URL,
                provider="mapbox",
                service="Mapbox forward geocoding",
                timeout=SEARCH_TIMEOUT,
                params={
                    "q": search_query,
                    "access_token": mapbox_token,
                    "country": "NG",
                    "language": "en",
                    "limit": 10,
                    "autocomplete": "false",
                    "permanent": "true",
                    "types": "country,region,postcode,district,place,locality,neighborhood,street,address",
                },
            )
            mapbox_ok = (
                mapbox_res.ok
                and isinstance(mapbox_res.payload, dict)
                and isinstance(mapbox_res.payload.get("features"), list)
            )
            if mapbox_res.ok and not mapbox_ok:
                logger.warning("Mapbox forward geocoding returned unexpected payload type.")
            if mapbox_ok:
                parsed = _parse_mapbox_results(mapbox_res.payload["features"])
                if parsed:
                    frozen = tuple(parsed)
                    _search_cache.set(cache_key, frozen, ttl_seconds=SEARCH_CACHE_TTL_S)
                    return frozen

        nom_res = await _provider_json(
            client,
            NOMINATIM_SEARCH_URL,
            provider="nominatim",
            service="Nominatim search",
            timeout=SEARCH_TIMEOUT,
            params={
                "q": search_query,
                "format": "jsonv2",
                "limit": SEARCH_RESULT_LIMIT,
                "countrycodes": "ng",
                "addressdetails": 1,
                "dedupe": 1,
            },
            headers=headers,
        )
        nominatim_ok = nom_res.ok and isinstance(nom_res.payload, list)
        if nom_res.ok and not nominatim_ok:
            logger.warning("Nominatim search returned unexpected payload type.")

        if nominatim_ok:
            parsed = _parse_nominatim_results(nom_res.payload)
            if parsed:
                frozen = tuple(parsed)
                _search_cache.set(cache_key, frozen, ttl_seconds=SEARCH_CACHE_TTL_S)
                return frozen

        # Fall back to Photon if Nominatim failed OR returned zero usable Nigerian hits.
        photon_res = await _provider_json(
            client,
            PHOTON_SEARCH_URL,
            provider="photon",
            service="Photon search",
            timeout=SEARCH_TIMEOUT,
            params={
                "q": search_query,
                "limit": SEARCH_RESULT_LIMIT,
                "lang": "en",
                "bbox": NIGERIA_BBOX,
            },
            headers=headers,
        )
        photon_ok = (
            photon_res.ok
            and isinstance(photon_res.payload, dict)
            and isinstance(photon_res.payload.get("features"), list)
        )
        if photon_res.ok and not photon_ok:
            logger.warning("Photon search returned unexpected payload type.")

        if photon_ok:
            parsed_photon = tuple(_parse_photon_results(photon_res.payload["features"]))
            if parsed_photon:
                frozen = parsed_photon
                _search_cache.set(cache_key, frozen, ttl_seconds=SEARCH_CACHE_TTL_S)
                return frozen
            _search_cache.set(cache_key, (), ttl_seconds=EMPTY_SEARCH_CACHE_TTL_S)
            return ()

        if nominatim_ok:
            # Don't cache [] while Photon is down so fuzzy hits recover immediately.
            return ()
        if mapbox_ok:
            _search_cache.set(cache_key, (), ttl_seconds=EMPTY_SEARCH_CACHE_TTL_S)
            return ()

        logger.error(
            "Location search unavailable: Mapbox attempted=%s valid_payload=%s, "
            "Nominatim valid_payload=%s, Photon valid_payload=%s.",
            mapbox_attempted,
            mapbox_ok,
            nominatim_ok,
            photon_ok,
        )
        raise ServiceUnavailable("Location search is temporarily unavailable.")

    results = await _search_flight.run(cache_key, _load)
    return LocationSearchResponse(results=list(results))


@router.get("/reverse", response_model=ReverseGeocodeResponse)
async def reverse_geocode(
    _: CurrentAccount,
    settings: Annotated[Settings, Depends(get_app_settings)],
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    latitude: float = Query(ge=-90, le=90),
    longitude: float = Query(ge=-180, le=180),
) -> ReverseGeocodeResponse:
    """Resolve an approximate Nigerian area, broadening the lookup when needed."""
    if _coordinates(latitude, longitude) is None:
        raise HTTPException(status_code=422, detail="Coordinates must be finite numbers.")

    # Round before querying so doorstep GPS isn't sent upstream and cache cells match identically.
    rounded_lat = _round_coord(latitude, 3)
    rounded_lon = _round_coord(longitude, 3)
    lat_str = f"{rounded_lat:.3f}"
    lon_str = f"{rounded_lon:.3f}"
    cache_key = (rounded_lat, rounded_lon)

    cached = _reverse_cache.get(cache_key)
    if cached is not _MISS:
        return ReverseGeocodeResponse(area=cached)

    async def _load() -> str | None:
        hit = _reverse_cache.get(cache_key)
        if hit is not _MISS:
            return hit

        mapbox_token = (
            settings.mapbox_geocoding_token.get_secret_value().strip()
            if settings.mapbox_geocoding_token is not None
            else ""
        )
        mapbox_ok = False
        if mapbox_token:
            mapbox_res = await _provider_json(
                client,
                MAPBOX_REVERSE_URL,
                provider="mapbox",
                service="Mapbox reverse geocoding",
                timeout=REVERSE_TIMEOUT,
                params={
                    "latitude": lat_str,
                    "longitude": lon_str,
                    "access_token": mapbox_token,
                    "language": "en",
                    "permanent": "true",
                    "types": "neighborhood,locality,place,region,district",
                },
            )
            mapbox_ok = (
                mapbox_res.ok
                and isinstance(mapbox_res.payload, dict)
                and isinstance(mapbox_res.payload.get("features"), list)
            )
            if mapbox_res.ok and not mapbox_ok:
                logger.warning("Mapbox reverse geocoding returned unexpected payload type.")
            if mapbox_ok:
                for feature in mapbox_res.payload["features"]:
                    if not isinstance(feature, dict):
                        continue
                    properties = feature.get("properties")
                    if not isinstance(properties, dict):
                        continue
                    components = _mapbox_context_components(properties.get("context"))
                    status, area = _place_area(
                        components,
                        fallback_text=_first_string(
                            properties,
                            "full_address",
                            "place_formatted",
                            "name_preferred",
                            "name",
                        ),
                    )
                    if status is _PlaceStatus.RESOLVED and area is not None:
                        _reverse_cache.set(cache_key, area, ttl_seconds=REVERSE_CACHE_TTL_S)
                        return area
                    if status is _PlaceStatus.OUTSIDE_COUNTRY:
                        _reverse_cache.set(
                            cache_key,
                            None,
                            ttl_seconds=EMPTY_REVERSE_CACHE_TTL_S,
                        )
                        return None

        opencage_key = (
            settings.opencage_api_key.get_secret_value().strip()
            if settings.opencage_api_key is not None
            else ""
        )
        opencage_ok = False

        if opencage_key:
            oc_res = await _provider_json(
                client,
                OPENCAGE_REVERSE_URL,
                provider="opencage",
                service="OpenCage reverse geocoding",
                timeout=REVERSE_TIMEOUT,
                params={
                    "q": f"{lat_str},{lon_str}",
                    "key": opencage_key,
                    "no_annotations": 1,
                    "limit": 1,
                },
            )
            if (
                oc_res.ok
                and isinstance(oc_res.payload, dict)
                and isinstance(oc_res.payload.get("results"), list)
            ):
                opencage_ok = True
                oc_results = oc_res.payload["results"]
                if oc_results and isinstance(oc_results[0], dict):
                    status, area = _place_area(
                        oc_results[0].get("components"),
                        fallback_text=oc_results[0].get("formatted"),
                    )
                    if status is _PlaceStatus.RESOLVED and area is not None:
                        _reverse_cache.set(cache_key, area, ttl_seconds=REVERSE_CACHE_TTL_S)
                        return area
                    if status is _PlaceStatus.OUTSIDE_COUNTRY:
                        _reverse_cache.set(cache_key, None, ttl_seconds=EMPTY_REVERSE_CACHE_TTL_S)
                        return None
            elif oc_res.ok:
                logger.warning("OpenCage reverse geocoding returned unexpected payload type.")

        nominatim_ok = False
        for zoom in (14, 10):
            nom_res = await _provider_json(
                client,
                NOMINATIM_REVERSE_URL,
                provider="nominatim",
                service="Nominatim reverse geocoding",
                timeout=REVERSE_TIMEOUT,
                params={
                    "lat": lat_str,
                    "lon": lon_str,
                    "format": "jsonv2",
                    "zoom": zoom,
                },
                headers={"User-Agent": _nominatim_user_agent(settings)},
            )
            if nom_res.ok and isinstance(nom_res.payload, dict):
                nominatim_ok = True
                if "error" in nom_res.payload:
                    continue
                status, area = _place_area(
                    nom_res.payload.get("address"),
                    fallback_text=nom_res.payload.get("display_name"),
                )
                if status is _PlaceStatus.RESOLVED and area is not None:
                    _reverse_cache.set(cache_key, area, ttl_seconds=REVERSE_CACHE_TTL_S)
                    return area
                if status is _PlaceStatus.OUTSIDE_COUNTRY:
                    _reverse_cache.set(cache_key, None, ttl_seconds=EMPTY_REVERSE_CACHE_TTL_S)
                    return None
            elif nom_res.ok:
                logger.warning("Nominatim reverse geocoding returned unexpected payload type.")

        if not mapbox_ok and not opencage_ok and not nominatim_ok:
            raise ServiceUnavailable("Location lookup is temporarily unavailable.")

        if mapbox_ok or ((not opencage_key or opencage_ok) and nominatim_ok):
            _reverse_cache.set(cache_key, None, ttl_seconds=EMPTY_REVERSE_CACHE_TTL_S)
        return None

    area = await _reverse_flight.run(cache_key, _load)
    return ReverseGeocodeResponse(area=area)