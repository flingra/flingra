import asyncio

import httpx
import pytest

from app.config import Settings
from app.routes import auth, location


@pytest.fixture(autouse=True)
def reset_location_state(monkeypatch) -> None:
    monkeypatch.setattr(
        location,
        "_search_cache",
        location._TTLCache(
            max_entries=location.SEARCH_CACHE_MAX_ENTRIES,
            ttl_seconds=location.SEARCH_CACHE_TTL_S,
        ),
    )
    monkeypatch.setattr(
        location,
        "_reverse_cache",
        location._TTLCache(
            max_entries=location.REVERSE_CACHE_MAX_ENTRIES,
            ttl_seconds=location.REVERSE_CACHE_TTL_S,
        ),
    )
    monkeypatch.setattr(location, "_search_flight", location._SingleFlight())
    monkeypatch.setattr(location, "_reverse_flight", location._SingleFlight())
    monkeypatch.setattr(location, "_cooldowns", location._ProviderCooldowns())
    monkeypatch.setattr(
        location,
        "_nominatim_request_gate",
        location._NominatimRequestGate(min_interval_s=0),
    )


def authenticated_location_client(api_client):
    client, _ = api_client
    client.app.dependency_overrides[auth.get_authenticated_account] = lambda: auth.AuthenticatedAccount(
        {"id": "test-account", "email_verified": True, "onboarding_complete": True}
    )
    return client


def mock_provider_responses(
    client,
    monkeypatch,
    responses: list[httpx.Response | Exception],
) -> list[httpx.Request]:
    requests: list[httpx.Request] = []

    async def mock_get(url, *, params=None, headers=None, **_kwargs):
        requests.append(httpx.Request("GET", url, params=params, headers=headers))
        if not responses:
            raise AssertionError("Unexpected location provider request.")
        response = responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

    monkeypatch.setattr(client.app.state.location_http_client, "get", mock_get)
    return requests


def test_location_search_returns_nominatim_results_without_maps_key(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    client.app.state.settings = Settings(
        _env_file=None,
        nominatim_user_agent="Flingra geocoder (geo@example.test)",
    )
    response = httpx.Response(
        200,
        json=[
            {
                "display_name": "Lekki Conservation Center, Lagos, Nigeria",
                "lat": "6.436208",
                "lon": "3.535577",
                "address": {
                    "park": "Lekki Conservation Center",
                    "state": "Lagos",
                    "country_code": "ng",
                },
            }
        ],
        request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL),
    )
    requests = mock_provider_responses(client, monkeypatch, [response])

    result = client.get("/location/search", params={"q": "Lekki Conservation Center"})

    assert result.status_code == 200
    assert result.json() == {
        "results": [
            {
                "name": "Lekki Conservation Center, Lagos, Nigeria",
                "area": "Lekki Conservation Center, Lagos",
                "latitude": 6.436208,
                "longitude": 3.535577,
                "source": "openstreetmap",
            }
        ]
    }
    assert len(requests) == 1
    assert requests[0].url.host == "nominatim.openstreetmap.org"
    assert requests[0].headers["User-Agent"] == "Flingra geocoder (geo@example.test)"
    assert requests[0].url.params["countrycodes"] == "ng"
    cached_result = client.get(
        "/location/search",
        params={"q": "Lekki   Conservation Center, Nigeria"},
    )
    assert cached_result.status_code == 200
    assert cached_result.json() == result.json()
    assert len(requests) == 1


def test_location_search_uses_mapbox_when_configured(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    client.app.state.settings = Settings(_env_file=None, mapbox_geocoding_token="test-mapbox-token")
    response = httpx.Response(
        200,
        json={
            "features": [
                {
                    "geometry": {
                        "type": "Point",
                        "coordinates": [3.535577, 6.436208],
                    },
                    "properties": {
                        "name": "Lekki Phase 1",
                        "full_address": "Lekki Phase 1, Lagos, Nigeria",
                        "context": {
                            "neighborhood": {"name": "Lekki Phase 1"},
                            "place": {"name": "Lagos"},
                            "region": {"name": "Lagos"},
                            "country": {
                                "name": "Nigeria",
                                "country_code": "NG",
                            },
                        },
                    },
                }
            ]
        },
        request=httpx.Request("GET", location.MAPBOX_FORWARD_URL),
    )
    requests = mock_provider_responses(client, monkeypatch, [response])

    result = client.get("/location/search", params={"q": "Lekki Phase 1"})

    assert result.status_code == 200
    assert result.json()["results"] == [
        {
            "name": "Lekki Phase 1, Lagos, Nigeria",
            "area": "Lekki Phase 1, Lagos",
            "latitude": 6.436208,
            "longitude": 3.535577,
            "source": "mapbox",
        }
    ]
    assert requests[0].url.host == "api.mapbox.com"
    assert requests[0].url.params["country"] == "NG"
    assert requests[0].url.params["permanent"] == "true"
    assert requests[0].url.params["autocomplete"] == "false"
    assert requests[0].url.params["access_token"] == "test-mapbox-token"


def test_location_search_falls_back_when_mapbox_rejects_token(api_client, monkeypatch, caplog) -> None:
    client = authenticated_location_client(api_client)
    client.app.state.settings = Settings(_env_file=None, mapbox_geocoding_token="test-mapbox-token")
    responses = [
        httpx.Response(401, request=httpx.Request("GET", location.MAPBOX_FORWARD_URL)),
        httpx.Response(
            200,
            json=[
                {
                    "display_name": "Lekki, Lagos, Nigeria",
                    "lat": "6.436208",
                    "lon": "3.535577",
                    "address": {
                        "suburb": "Lekki",
                        "city": "Lagos",
                        "country_code": "ng",
                    },
                }
            ],
            request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL),
        ),
    ]
    mock_provider_responses(client, monkeypatch, responses)

    result = client.get("/location/search", params={"q": "Lekki invalid Mapbox token"})

    assert result.status_code == 200
    assert result.json()["results"][0]["area"] == "Lekki, Lagos"
    assert "Mapbox forward geocoding returned HTTP 401" in caplog.text
    assert "test-mapbox-token" not in caplog.text


def test_location_search_falls_back_when_mapbox_is_unavailable(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    client.app.state.settings = Settings(_env_file=None, mapbox_geocoding_token="test-mapbox-token")
    responses = [
        httpx.Response(503, request=httpx.Request("GET", location.MAPBOX_FORWARD_URL)),
        httpx.Response(
            200,
            json=[
                {
                    "display_name": "Lekki, Lagos, Nigeria",
                    "lat": "6.436208",
                    "lon": "3.535577",
                    "address": {
                        "suburb": "Lekki",
                        "city": "Lagos",
                        "country_code": "ng",
                    },
                }
            ],
            request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL),
        ),
    ]
    requests = mock_provider_responses(client, monkeypatch, responses)

    result = client.get("/location/search", params={"q": "Lekki Mapbox fallback"})

    assert result.status_code == 200
    assert result.json()["results"][0]["area"] == "Lekki, Lagos"
    assert [request.url.host for request in requests] == [
        "api.mapbox.com",
        "nominatim.openstreetmap.org",
    ]


def test_location_search_falls_back_to_photon(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    responses = [
        httpx.Response(
            503,
            request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL),
        ),
        httpx.Response(
            200,
            json={
                "features": [
                    {
                        "properties": {
                            "name": "Lekki",
                            "city": "Lagos",
                            "state": "Lagos",
                            "country": "Nigeria",
                        },
                        "geometry": {
                            "type": "Point",
                            "coordinates": [3.535, 6.436],
                        },
                    }
                ]
            },
            request=httpx.Request("GET", location.PHOTON_SEARCH_URL),
        ),
    ]
    requests = mock_provider_responses(client, monkeypatch, responses)

    result = client.get("/location/search", params={"q": "Lekki fallback test"})

    assert result.status_code == 200
    assert result.json()["results"] == [
        {
            "name": "Lekki, Lagos, Nigeria",
            "area": "Lekki, Lagos",
            "latitude": 6.436,
            "longitude": 3.535,
            "source": "openstreetmap",
        }
    ]
    assert [request.url.host for request in requests] == [
        "nominatim.openstreetmap.org",
        "photon.komoot.io",
    ]


def test_location_search_reports_provider_statuses_when_all_providers_fail(
    api_client,
    monkeypatch,
    caplog,
) -> None:
    client = authenticated_location_client(api_client)
    mock_provider_responses(
        client,
        monkeypatch,
        [
            httpx.Response(429, request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL)),
            httpx.Response(503, request=httpx.Request("GET", location.PHOTON_SEARCH_URL)),
        ],
    )

    result = client.get("/location/search", params={"q": "Unavailable location test"})

    assert result.status_code == 503
    assert result.json()["error"]["message"] == "Location search is temporarily unavailable."
    assert "Nominatim search returned HTTP 429" in caplog.text
    assert "Photon search returned HTTP 503" in caplog.text
    assert "Mapbox attempted=False" in caplog.text


def test_location_search_does_not_return_unverified_static_coordinates(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    mock_provider_responses(
        client,
        monkeypatch,
        [
            httpx.Response(429, request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL)),
            httpx.Response(503, request=httpx.Request("GET", location.PHOTON_SEARCH_URL)),
        ],
    )

    result = client.get("/location/search", params={"q": "Lekki"})

    assert result.status_code == 503
    assert result.json()["error"]["message"] == "Location search is temporarily unavailable."


def test_location_search_falls_back_to_photon_after_provider_timeout(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    timeout = httpx.ConnectTimeout(
        "Nominatim connection timed out",
        request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL),
    )
    photon_response = httpx.Response(
        200,
        json={
            "features": [
                {
                    "properties": {
                        "name": "Lekki",
                        "city": "Lagos",
                        "country": "Nigeria",
                    },
                    "geometry": {
                        "type": "Point",
                        "coordinates": [3.535, 6.436],
                    },
                }
            ]
        },
        request=httpx.Request("GET", location.PHOTON_SEARCH_URL),
    )
    requests = mock_provider_responses(client, monkeypatch, [timeout, photon_response])

    result = client.get("/location/search", params={"q": "Lekki timeout fallback"})

    assert result.status_code == 200
    assert result.json()["results"][0]["area"] == "Lekki, Lagos"
    assert [request.url.host for request in requests] == [
        "nominatim.openstreetmap.org",
        "photon.komoot.io",
    ]


def test_location_search_falls_back_after_invalid_provider_payload(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    responses = [
        httpx.Response(
            200,
            json={"features": "invalid"},
            request=httpx.Request("GET", location.MAPBOX_FORWARD_URL),
        ),
        httpx.Response(
            200,
            json={"unexpected": "shape"},
            request=httpx.Request("GET", location.NOMINATIM_SEARCH_URL),
        ),
        httpx.Response(
            200,
            json={
                "features": [
                    {
                        "properties": {
                            "name": "Lekki",
                            "city": "Lagos",
                            "country": "Nigeria",
                        },
                        "geometry": {
                            "type": "Point",
                            "coordinates": [3.535, 6.436],
                        },
                    }
                ]
            },
            request=httpx.Request("GET", location.PHOTON_SEARCH_URL),
        ),
    ]
    client.app.state.settings = Settings(_env_file=None, mapbox_geocoding_token="test-mapbox-token")
    requests = mock_provider_responses(client, monkeypatch, responses)

    result = client.get("/location/search", params={"q": "Lekki invalid payload fallback"})

    assert result.status_code == 200
    assert result.json()["results"][0]["area"] == "Lekki, Lagos"
    assert [request.url.host for request in requests] == [
        "api.mapbox.com",
        "nominatim.openstreetmap.org",
        "photon.komoot.io",
    ]


def test_reverse_geocode_uses_configured_opencage_key(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    client.app.state.settings = Settings(_env_file=None, opencage_api_key="test-key")
    response = httpx.Response(
        200,
        json={
            "results": [
                {
                    "components": {
                        "suburb": "Lekki",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country_code": "ng",
                    }
                }
            ]
        },
        request=httpx.Request("GET", location.OPENCAGE_REVERSE_URL),
    )
    requests = mock_provider_responses(client, monkeypatch, [response])

    result = client.get("/location/reverse", params={"latitude": 6.453, "longitude": 3.473})

    assert result.status_code == 200
    assert result.json() == {"area": "Lekki, Lagos"}
    assert requests[0].url.host == "api.opencagedata.com"
    assert requests[0].url.params["key"] == "test-key"


def test_reverse_geocode_uses_mapbox_when_configured(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    client.app.state.settings = Settings(_env_file=None, mapbox_geocoding_token="test-mapbox-token")
    response = httpx.Response(
        200,
        json={
            "features": [
                {
                    "properties": {
                        "full_address": "Lekki, Lagos, Nigeria",
                        "context": {
                            "neighborhood": {"name": "Lekki"},
                            "place": {"name": "Lagos"},
                            "region": {"name": "Lagos"},
                            "country": {
                                "name": "Nigeria",
                                "country_code": "NG",
                            },
                        },
                    }
                }
            ]
        },
        request=httpx.Request("GET", location.MAPBOX_REVERSE_URL),
    )
    requests = mock_provider_responses(client, monkeypatch, [response])

    result = client.get("/location/reverse", params={"latitude": 6.453, "longitude": 3.473})

    assert result.status_code == 200
    assert result.json() == {"area": "Lekki, Lagos"}
    assert requests[0].url.host == "api.mapbox.com"
    assert requests[0].url.params["latitude"] == "6.453"
    assert requests[0].url.params["longitude"] == "3.473"
    assert requests[0].url.params["permanent"] == "true"
    assert requests[0].url.params["access_token"] == "test-mapbox-token"


def test_reverse_geocode_falls_back_to_nominatim(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    client.app.state.settings = Settings(_env_file=None, opencage_api_key="test-key")
    responses = [
        httpx.Response(503, request=httpx.Request("GET", location.OPENCAGE_REVERSE_URL)),
        httpx.Response(
            200,
            json={
                "address": {
                    "suburb": "Lekki",
                    "city": "Lagos",
                    "state": "Lagos",
                    "country_code": "ng",
                }
            },
            request=httpx.Request("GET", location.NOMINATIM_REVERSE_URL),
        ),
    ]
    requests = mock_provider_responses(client, monkeypatch, responses)

    result = client.get("/location/reverse", params={"latitude": 6.45, "longitude": 3.47})

    assert result.status_code == 200
    assert result.json() == {"area": "Lekki, Lagos"}
    assert [request.url.host for request in requests] == [
        "api.opencagedata.com",
        "nominatim.openstreetmap.org",
    ]


def test_reverse_geocode_uses_nominatim_without_opencage_key(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    response = httpx.Response(
        200,
        json={
            "address": {
                "neighbourhood": "Lekki",
                "city": "Lagos",
                "country_code": "ng",
            }
        },
        request=httpx.Request("GET", location.NOMINATIM_REVERSE_URL),
    )
    requests = mock_provider_responses(client, monkeypatch, [response])

    result = client.get("/location/reverse", params={"latitude": 6.452, "longitude": 3.472})

    assert result.status_code == 200
    assert result.json() == {"area": "Lekki, Lagos"}
    assert [request.url.host for request in requests] == ["nominatim.openstreetmap.org"]


def test_reverse_geocode_broadens_to_nearest_named_area(api_client, monkeypatch) -> None:
    client = authenticated_location_client(api_client)
    responses = [
        httpx.Response(
            200,
            json={"address": {"country_code": "ng"}, "display_name": "Nigeria"},
            request=httpx.Request("GET", location.NOMINATIM_REVERSE_URL),
        ),
        httpx.Response(
            200,
            json={
                "address": {
                    "city": "Lagos",
                    "state": "Lagos",
                    "country_code": "ng",
                },
                "display_name": "Lagos, Nigeria",
            },
            request=httpx.Request("GET", location.NOMINATIM_REVERSE_URL),
        ),
    ]
    requests = mock_provider_responses(client, monkeypatch, responses)

    result = client.get("/location/reverse", params={"latitude": 6.452, "longitude": 3.472})

    assert result.status_code == 200
    assert result.json() == {"area": "Lagos"}
    assert [request.url.params["zoom"] for request in requests] == ["14", "10"]


def test_nominatim_request_gate_spaces_concurrent_requests() -> None:
    async def check_spacing() -> None:
        gate = location._NominatimRequestGate(min_interval_s=0.02)
        starts: list[float] = []

        async def make_request() -> None:
            async with gate.slot():
                starts.append(asyncio.get_running_loop().time())
                await asyncio.sleep(0)

        await asyncio.gather(make_request(), make_request())
        assert starts[1] - starts[0] >= 0.02

    asyncio.run(check_spacing())


def test_nominatim_cooldown_skips_queued_requests() -> None:
    class RateLimitedClient:
        calls = 0

        async def get(self, url, **_kwargs):
            self.calls += 1
            await asyncio.sleep(0)
            return httpx.Response(
                429,
                headers={"Retry-After": "30"},
                request=httpx.Request("GET", url),
            )

    async def check_cooldown() -> None:
        client = RateLimitedClient()
        async def make_request():
            return await location._provider_json(
                client,
                location.NOMINATIM_SEARCH_URL,
                provider="nominatim",
                service="Nominatim test",
                timeout=location.SEARCH_TIMEOUT,
                params={"q": "test"},
            )

        results = await asyncio.gather(make_request(), make_request())
        assert client.calls == 1
        assert all(not result.ok for result in results)

    asyncio.run(check_cooldown())


def test_coordinates_reject_booleans_and_invalid_numbers() -> None:
    assert location._coordinates(True, 3.4) is None
    assert location._coordinates("nan", 3.4) is None
    assert location._coordinates("91", 3.4) is None
