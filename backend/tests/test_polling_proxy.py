import httpx


class PollingClientStub:
    def __init__(self) -> None:
        self.request: tuple[str, list[tuple[str, str]], dict[str, str]] | None = None

    async def get(
        self,
        url: str,
        *,
        params: list[tuple[str, str]],
        headers: dict[str, str],
    ) -> httpx.Response:
        self.request = (url, params, headers)
        return httpx.Response(200, json={"events": [], "cursor": 14})


def test_proxy_forwards_poll_request_and_session_cookie(api_client) -> None:
    client, _ = api_client
    polling_client = PollingClientStub()
    client.app.state.settings.polling_server_url = "https://polling.example.test/"
    client.app.state.polling_http_client = polling_client
    client.cookies.set("flingra_session", "session-token")

    response = client.get("/polling-proxy/realtime/events?after=14")

    assert response.status_code == 200
    assert response.json() == {"events": [], "cursor": 14}
    assert polling_client.request == (
        "https://polling.example.test/realtime/events",
        [("after", "14")],
        {"Accept": "application/json", "Cookie": "flingra_session=session-token"},
    )


def test_proxy_allows_only_the_frontend_polling_routes(api_client) -> None:
    client, _ = api_client
    client.app.state.settings.polling_server_url = "https://polling.example.test"
    client.app.state.polling_http_client = PollingClientStub()
    paths = (
        "/polling-proxy/discovery?cursor=0",
        "/polling-proxy/chat/threads/thread-1/messages",
        "/polling-proxy/calls/incoming",
        "/polling-proxy/calls/call-1",
        "/polling-proxy/live-streams/stream-1",
        "/polling-proxy/live-streams/stream-1/participants",
        "/polling-proxy/live-streams/stream-1/viewers",
        "/polling-proxy/live-streams/stream-1/messages",
        "/polling-proxy/live-streams/stream-1/join-requests",
        "/polling-proxy/admin/live-streams",
    )

    for path in paths:
        assert client.get(path).status_code == 200


def test_proxy_rejects_non_polling_routes(api_client) -> None:
    client, _ = api_client

    response = client.get("/polling-proxy/auth/session")

    assert response.status_code == 404


def test_proxy_reports_missing_polling_service(api_client) -> None:
    client, _ = api_client

    response = client.get("/polling-proxy/realtime/events")

    assert response.status_code == 503
