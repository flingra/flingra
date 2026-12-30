import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from app.dependencies import db_session
from app.routes import auth


def _session(client):
    generator = client.app.dependency_overrides[db_session]()
    return next(generator), generator


def _create_viewer(client, monkeypatch, *, document_status="verified", sex="man"):
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    response = client.post(
        "/auth/signup",
        json={
            "sex": sex,
            "username": "discoveryviewer",
            "identifier": "viewer@example.test",
            "password": "secure-password-123",
            "dateOfBirth": "1990-02-10",
            "acceptedTerms": True,
        },
    )
    assert response.status_code == 201
    account_id = client.get("/auth/session").json()["accountId"]
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE accounts SET email_verified = TRUE WHERE id = :account_id"),
            {"account_id": account_id},
        )
        db.execute(
            text(
                """
                UPDATE profiles
                SET display_name = 'Viewer', bio = '', photos = '[]', interests = '[]',
                    identity = :identity, latitude = 6.5, longitude = 3.4,
                    onboarding_complete = TRUE, moderation_status = 'approved',
                    document_verification = :document_status
                WHERE account_id = :account_id
                """
            ),
            {
                "account_id": account_id,
                "document_status": document_status,
                "identity": sex,
            },
        )
        db.commit()
    finally:
        generator.close()
    return account_id


@pytest.mark.parametrize(
    ("viewer_gender", "opposite_gender"),
    [("man", "woman"), ("woman", "man")],
)
def test_discovery_only_shows_opposite_gender_profiles(
    api_client, monkeypatch, viewer_gender, opposite_gender
) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch, sex=viewer_gender)
    opposite_id = _create_candidate(
        client,
        username="oppositecandidate",
        identity=opposite_gender,
        discoverable_by="everyone",
        wants_to_discover="everyone",
        show_on_map=True,
    )
    same_gender_id = _create_candidate(
        client,
        username="samecandidate",
        identity=viewer_gender,
        discoverable_by="everyone",
        wants_to_discover="everyone",
        show_on_map=True,
    )

    feed = client.get("/discovery")
    assert feed.status_code == 200
    assert {item["id"] for item in feed.json()["items"]} == {opposite_id}

    search = client.get("/discovery/search?q=candidate")
    assert search.status_code == 200
    assert {item["id"] for item in search.json()} == {opposite_id}

    map_response = client.get(
        "/discovery/map",
        params={"latitude": 6.5, "longitude": 3.4, "radiusKm": 25},
    )
    assert map_response.status_code == 200
    assert {item["id"] for item in map_response.json()["items"]} == {opposite_id}

    assert client.get(f"/profiles/{opposite_id}").status_code == 200
    assert client.get(f"/profiles/{same_gender_id}").status_code == 404


def _create_candidate(
    client,
    *,
    username="candidate",
    display_name="Candidate",
    identity="woman",
    email_verified=True,
    moderation_status="approved",
    document_status="verified",
    discoverable_by="men",
    wants_to_discover="men",
    latitude=6.51,
    longitude=3.4,
    show_on_map=False,
    demo_cohort_id=None,
):
    account_id = uuid.uuid4().hex
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO accounts (
                    id, email, identifier, identifier_type, password_hash, date_of_birth,
                    gender, terms_version, privacy_version, email_verified, account_state
                )
                VALUES (
                    :id, :email, :email, 'email', 'test-hash', '1995-02-10',
                    :identity, 'test', 'test', :email_verified, 'active'
                )
                """
            ),
            {
                "id": account_id,
                "email": f"{account_id}@example.test",
                "identity": identity,
                "email_verified": email_verified,
            },
        )
        db.execute(
            text(
                """
                INSERT INTO profiles (
                    account_id, username, display_name, bio, photos, videos, age_range, area,
                    interests, discoverable_by, wants_to_discover, identity, show_identity,
                    subscription_tier, moderation_status, onboarding_complete,
                    document_verification, latitude, longitude, show_on_map, demo_cohort_id
                )
                VALUES (
                    :account_id, :username, :display_name, 'A test profile',
                    '["/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]',
                    '[{"url":"https://media.example.test/demo.mp4"}]', '30–35', 'Yaba, Lagos',
                    '["Tech"]', :discoverable_by, :wants_to_discover, :identity, TRUE,
                    'free', :moderation_status, TRUE, :document_status, :latitude, :longitude,
                    :show_on_map,
                    :demo_cohort_id
                )
                """
            ),
            {
                "account_id": account_id,
                "username": username,
                "display_name": display_name,
                "identity": identity,
                "discoverable_by": discoverable_by,
                "wants_to_discover": wants_to_discover,
                "moderation_status": moderation_status,
                "document_status": document_status,
                "latitude": latitude,
                "longitude": longitude,
                "show_on_map": show_on_map,
                "demo_cohort_id": demo_cohort_id,
            },
        )
        db.commit()
    finally:
        generator.close()
    return account_id


def test_vip_listing_and_nearby_videos_use_visible_profiles(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    vip_id = _create_candidate(client, username="activevip", display_name="Active VIP")
    expired_id = _create_candidate(client, username="expiredvip", display_name="Expired VIP")

    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET subscription_tier = 'vip', vip_expires_at = :active_expiry
                WHERE account_id = :id
                """
            ),
            {"id": vip_id, "active_expiry": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=1)},
        )
        db.execute(
            text(
                """
                UPDATE profiles
                SET subscription_tier = 'vip', vip_expires_at = :expired_expiry,
                    videos = :videos
                WHERE account_id = :id
                """
            ),
            {
                "id": expired_id,
                "expired_expiry": datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=1),
                "videos": json.dumps(
                    [
                        {"url": "/media/11111111111111111111111111111111", "locked": True},
                        {"url": "/media/22222222222222222222222222222222", "locked": True},
                    ]
                ),
            },
        )
        db.execute(
            text("UPDATE profiles SET videos = :videos WHERE account_id = :id"),
            {
                "id": vip_id,
                "videos": json.dumps([{"url": "/media/33333333333333333333333333333333", "locked": False}]),
            },
        )
        db.commit()
    finally:
        generator.close()

    vip_payload = client.get("/profiles").json()
    assert {profile["id"] for profile in vip_payload} == {vip_id}

    nearby_payload = client.get("/videos/nearby").json()
    assert {video["authorId"] for video in nearby_payload} == {vip_id}
    assert nearby_payload[0]["video"] == "/media/33333333333333333333333333333333"


def test_people_search_returns_only_visible_profiles_with_avatar(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    visible_id = _create_candidate(
        client,
        username="wonderwoman",
        display_name="Wonder Woman",
    )
    _create_candidate(
        client,
        username="wonderhidden",
        display_name="Wonder Hidden",
        document_status="pending",
    )

    response = client.get("/discovery/search?q=wonder")

    assert response.status_code == 200
    assert response.json() == [
        {
            "id": visible_id,
            "username": "wonderwoman",
            "displayName": "Wonder Woman",
            "photo": "/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        }
    ]

    by_username = client.get("/discovery/search?q=%40wonderwoman")
    assert by_username.status_code == 200
    assert by_username.json()[0]["id"] == visible_id

    partial_username = client.get("/discovery/search?q=derwo")
    assert partial_username.status_code == 200
    assert partial_username.json()[0]["id"] == visible_id

    partial_display_name = client.get("/discovery/search?q=der+Wo")
    assert partial_display_name.status_code == 200
    assert partial_display_name.json()[0]["id"] == visible_id


def test_discovery_feed_filters_verified_profiles_and_paginates(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    candidate_ids = [_create_candidate(client) for _ in range(7)]
    _create_candidate(client, document_status="pending")
    _create_candidate(client, moderation_status="pending")
    _create_candidate(client, email_verified=False)
    _create_candidate(client, discoverable_by="women")
    _create_candidate(client, wants_to_discover="women")
    _create_candidate(client, identity="man")
    _create_candidate(client, latitude=7.0)

    query = (
        "minAge=21&maxAge=45&lookingFor=women&interests=Tech"
        "&latitude=6.5&longitude=3.4&maxDistanceKm=10"
    )
    first_page = client.get(f"/discovery?{query}")
    assert first_page.status_code == 200
    first_payload = first_page.json()
    assert len(first_payload["items"]) == 6
    assert first_payload["nextCursor"] == 6
    assert first_payload["distanceExpanded"] is False
    assert all(item["id"] in candidate_ids for item in first_payload["items"])
    assert first_payload["items"][0]["photos"] == ["/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]
    assert first_payload["items"][0]["videos"][0]["url"] == "https://media.example.test/demo.mp4"
    assert first_payload["items"][0]["ageRange"] == "30–35"
    assert first_payload["items"][0]["distanceKm"] == 1.1

    second_page = client.get(f"/discovery?{query}&cursor=6")
    assert second_page.status_code == 200
    assert len(second_page.json()["items"]) == 1
    assert second_page.json()["nextCursor"] is None
    assert first_payload["items"][0]["id"] != second_page.json()["items"][0]["id"]


def test_discovery_expands_to_other_locations_when_radius_has_no_profiles(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    candidate_ids = {
        _create_candidate(client, latitude=7.0, longitude=3.4)
        for _ in range(7)
    }

    params = {
        "lookingFor": "women",
        "latitude": 6.5,
        "longitude": 3.4,
        "maxDistanceKm": 10,
    }
    first_page = client.get("/discovery", params=params)
    assert first_page.status_code == 200
    first_payload = first_page.json()
    assert first_payload["distanceExpanded"] is True
    assert len(first_payload["items"]) == 6
    assert first_payload["nextCursor"] == 6
    assert {item["id"] for item in first_payload["items"]}.issubset(candidate_ids)

    second_page = client.get("/discovery", params={**params, "cursor": 6})
    assert second_page.status_code == 200
    assert second_page.json()["distanceExpanded"] is True
    assert len(second_page.json()["items"]) == 1
    assert {item["id"] for item in second_page.json()["items"]}.issubset(candidate_ids)


def test_discovery_requires_document_verification_and_rejects_live_filter(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch, document_status="pending")

    denied = client.get("/discovery")
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "IDENTITY_VERIFICATION_REQUIRED"

    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE profiles SET document_verification = 'verified' WHERE display_name = 'Viewer'")
        )
        db.commit()
    finally:
        generator.close()

    live_only = client.get("/discovery?liveOnly=true")
    assert live_only.status_code == 200
    assert live_only.json()["items"] == []


def test_profile_detail_only_returns_discoverable_verified_profiles(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    visible_id = _create_candidate(client)
    hidden_id = _create_candidate(client, document_status="pending")
    preview_image = "data:image/jpeg;base64,AA=="
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE profiles SET videos = :videos WHERE account_id = :account_id"),
            {
                "videos": json.dumps(
                    [
                        {
                            "url": "/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                            "locked": True,
                            "priceNaira": 500,
                            "previewImage": preview_image,
                        }
                    ]
                ),
                "account_id": visible_id,
            },
        )
        db.commit()
    finally:
        generator.close()

    visible = client.get(f"/profiles/{visible_id}")
    assert visible.status_code == 200
    assert visible.json()["id"] == visible_id
    assert visible.json()["videos"][0]["previewImage"] == preview_image

    discovery = client.get("/discovery").json()["items"]
    visible_feed_profile = next(profile for profile in discovery if profile["id"] == visible_id)
    assert visible_feed_profile["videos"][0]["previewImage"] is None

    hidden = client.get(f"/profiles/{hidden_id}")
    assert hidden.status_code == 404
    assert hidden.json()["error"]["code"] == "PROFILE_NOT_FOUND"


def test_presence_checks_only_visible_profile_and_returns_status_and_live_stream(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    visible_id = _create_candidate(client)
    hidden_id = _create_candidate(client, document_status="pending")
    stream_id = uuid.uuid4().hex
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO member_statuses (id, author_id, media_url, media_kind, expires_at)
                VALUES (:id, :author_id, '/media/status', 'image', :expires_at)
                """
            ),
            {
                "id": uuid.uuid4().hex,
                "author_id": visible_id,
                "expires_at": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(minutes=5),
            },
        )
        db.execute(
            text(
                """
                INSERT INTO live_streams (id, host_account_id, room_name, title, status)
                VALUES (:id, :host_id, :room_name, 'Test stream', 'live')
                """
            ),
            {"id": stream_id, "host_id": visible_id, "room_name": f"test-{stream_id}"},
        )
        db.commit()
    finally:
        generator.close()

    visible = client.get(f"/presence/{visible_id}")
    assert visible.status_code == 200
    assert visible.json() == {"hasStatus": True, "isLive": True, "streamId": stream_id}

    hidden = client.get(f"/presence/{hidden_id}")
    assert hidden.status_code == 404
    assert hidden.json()["error"]["code"] == "PROFILE_NOT_FOUND"


def test_demo_profiles_require_flag_and_are_marked(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    demo_id = _create_candidate(client, demo_cohort_id="discover-test")

    hidden = client.get("/discovery", params={"lookingFor": "women"})
    assert hidden.status_code == 200
    assert demo_id not in {profile["id"] for profile in hidden.json()["items"]}

    client.app.state.settings.demo_profiles_enabled = True
    visible = client.get("/discovery", params={"lookingFor": "women"})
    assert visible.status_code == 200
    demo = next(profile for profile in visible.json()["items"] if profile["id"] == demo_id)
    assert demo["isDemo"] is True
    assert client.get(f"/profiles/{demo_id}").json()["isDemo"] is True

    client.app.state.settings.demo_profiles_enabled = False
    assert client.get(f"/profiles/{demo_id}").status_code == 404


def test_current_location_sharing_can_be_enabled_and_stopped(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    csrf_token = client.cookies["flingra_csrf"]

    enabled = client.put(
        "/profiles/me/location-sharing",
        headers={"X-CSRF-Token": csrf_token},
        json={"latitude": 6.51234, "longitude": 3.45678},
    )
    assert enabled.status_code == 200
    assert enabled.json() == {"locationSharingEnabled": True}
    assert client.get("/profiles/me").json()["locationSharingEnabled"] is True

    db, generator = _session(client)
    try:
        location = db.execute(
            text(
                """
                SELECT live_latitude, live_longitude, location_shared_at
                FROM profiles WHERE display_name = 'Viewer'
                """
            )
        ).mappings().one()
        assert float(location["live_latitude"]) == 6.51234
        assert float(location["live_longitude"]) == 3.45678
        assert location["location_shared_at"] is not None
    finally:
        generator.close()

    stopped = client.delete(
        "/profiles/me/location-sharing",
        headers={"X-CSRF-Token": csrf_token},
    )
    assert stopped.status_code == 200
    assert stopped.json() == {"locationSharingEnabled": False}
    assert client.get("/profiles/me").json()["locationSharingEnabled"] is False


def test_discovery_uses_recent_live_coordinates_and_returns_coarse_location(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    candidate_id = _create_candidate(client, latitude=7.0, longitude=3.4)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET live_latitude = 6.51234, live_longitude = 3.45678,
                    location_shared_at = :shared_at
                WHERE account_id = :account_id
                """
            ),
            {
                "account_id": candidate_id,
                "shared_at": datetime.now(timezone.utc).replace(tzinfo=None),
            },
        )
        db.commit()
    finally:
        generator.close()

    nearby = client.get(
        "/discovery",
        params={
            "lookingFor": "women",
            "latitude": 6.5,
            "longitude": 3.4,
            "maxDistanceKm": 10,
        },
    )
    assert nearby.status_code == 200
    candidate = next(item for item in nearby.json()["items"] if item["id"] == candidate_id)
    assert candidate["latitude"] is None
    assert candidate["longitude"] is None
    assert candidate["distanceKm"] < 10

    db, generator = _session(client)
    try:
        db.execute(
            text(
                "UPDATE profiles SET location_shared_at = :shared_at WHERE account_id = :account_id"
            ),
            {
                "account_id": candidate_id,
                "shared_at": datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(minutes=6),
            },
        )
        db.commit()
    finally:
        generator.close()

    no_longer_nearby = client.get(
        "/discovery",
        params={
            "lookingFor": "women",
            "latitude": 6.5,
            "longitude": 3.4,
            "maxDistanceKm": 10,
        },
    )
    assert no_longer_nearby.status_code == 200
    fallback_payload = no_longer_nearby.json()
    assert fallback_payload["distanceExpanded"] is True
    fallback_candidate = next(item for item in fallback_payload["items"] if item["id"] == candidate_id)
    assert fallback_candidate["latitude"] is None
    assert fallback_candidate["longitude"] is None
    assert fallback_candidate["distanceKm"] > 10


def _map_query(client, **overrides):
    params = {
        "latitude": 6.5,
        "longitude": 3.4,
        "radiusKm": 25,
        "lookingFor": "women",
    }
    params.update(overrides)
    return client.get("/discovery/map", params=params)


def test_map_requires_visibility_and_preserves_discovery_eligibility(api_client, monkeypatch) -> None:
    client, _ = api_client
    viewer_id = _create_viewer(client, monkeypatch)
    visible_id = _create_candidate(client, latitude=6.51234, longitude=3.45678, show_on_map=True)
    opted_out_id = _create_candidate(client, show_on_map=False)
    outside_id = _create_candidate(client, latitude=7.0, show_on_map=True)
    no_location_id = _create_candidate(client, latitude=None, longitude=None, show_on_map=True)
    unverified_id = _create_candidate(client, document_status="pending", show_on_map=True)
    unverified_contact_id = _create_candidate(client, email_verified=False, show_on_map=True)
    unmoderated_id = _create_candidate(client, moderation_status="pending", show_on_map=True)
    wrong_audience_id = _create_candidate(client, discoverable_by="women", show_on_map=True)
    wrong_intent_id = _create_candidate(client, wants_to_discover="women", show_on_map=True)
    wrong_identity_id = _create_candidate(client, identity="man", show_on_map=True)
    demo_id = _create_candidate(client, demo_cohort_id="map-test", show_on_map=True)
    blocked_id = _create_candidate(client, show_on_map=True)
    reverse_blocked_id = _create_candidate(client, show_on_map=True)
    too_young_id = _create_candidate(client, show_on_map=True)

    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO safety_blocks (blocker_id, blocked_id)
                VALUES (:viewer_id, :blocked_id)
                """
            ),
            {"viewer_id": viewer_id, "blocked_id": blocked_id},
        )
        db.execute(
            text(
                """
                INSERT INTO safety_blocks (blocker_id, blocked_id)
                VALUES (:blocker_id, :viewer_id)
                """
            ),
            {"blocker_id": reverse_blocked_id, "viewer_id": viewer_id},
        )
        db.execute(
            text("UPDATE accounts SET date_of_birth = '2006-02-10' WHERE id = :account_id"),
            {"account_id": too_young_id},
        )
        db.commit()
    finally:
        generator.close()

    response = _map_query(client)

    assert response.status_code == 200
    payload = response.json()
    assert payload["nextCursor"] is None
    assert [item["id"] for item in payload["items"]] == [visible_id]
    marker = payload["items"][0]
    assert marker["latitude"] == 6.51
    assert marker["longitude"] == 3.46
    assert marker["photo"] == "/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    assert set(marker) == {"id", "displayName", "photo", "latitude", "longitude", "distanceKm"}
    assert opted_out_id not in {item["id"] for item in payload["items"]}
    assert outside_id not in {item["id"] for item in payload["items"]}
    assert no_location_id not in {item["id"] for item in payload["items"]}
    assert unverified_id not in {item["id"] for item in payload["items"]}
    assert unverified_contact_id not in {item["id"] for item in payload["items"]}
    assert unmoderated_id not in {item["id"] for item in payload["items"]}
    assert wrong_audience_id not in {item["id"] for item in payload["items"]}
    assert wrong_intent_id not in {item["id"] for item in payload["items"]}
    assert wrong_identity_id not in {item["id"] for item in payload["items"]}
    assert demo_id not in {item["id"] for item in payload["items"]}
    assert blocked_id not in {item["id"] for item in payload["items"]}
    assert reverse_blocked_id not in {item["id"] for item in payload["items"]}
    assert too_young_id not in {item["id"] for item in payload["items"]}


def test_map_uses_fresh_live_location_and_falls_back_to_saved_location(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    live_id = _create_candidate(client, latitude=7.0, show_on_map=True)
    saved_fallback_id = _create_candidate(client, latitude=6.51, show_on_map=True)
    expired_far_id = _create_candidate(client, latitude=7.0, show_on_map=True)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET live_latitude = :latitude, live_longitude = :longitude,
                    location_shared_at = :shared_at
                WHERE account_id = :account_id
                """
            ),
            [
                {
                    "account_id": live_id,
                    "latitude": 6.51234,
                    "longitude": 3.45678,
                    "shared_at": datetime.now(timezone.utc).replace(tzinfo=None),
                },
                {
                    "account_id": saved_fallback_id,
                    "latitude": 7.0,
                    "longitude": 3.4,
                    "shared_at": datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(minutes=6),
                },
                {
                    "account_id": expired_far_id,
                    "latitude": 6.51234,
                    "longitude": 3.45678,
                    "shared_at": datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(minutes=6),
                },
            ],
        )
        db.commit()
    finally:
        generator.close()

    response = _map_query(client)

    assert response.status_code == 200
    markers = {item["id"]: item for item in response.json()["items"]}
    assert markers[live_id]["latitude"] == 6.51
    assert markers[live_id]["longitude"] == 3.46
    assert markers[saved_fallback_id]["latitude"] == 6.51
    assert markers[saved_fallback_id]["longitude"] == 3.4
    assert expired_far_id not in markers


def test_map_visibility_preference_can_be_updated(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    candidate_id = _create_candidate(client, show_on_map=True)
    csrf_token = client.cookies["flingra_csrf"]

    assert client.get("/profiles/me").json()["showOnMap"] is False
    assert candidate_id in {item["id"] for item in _map_query(client).json()["items"]}
    enabled = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"showOnMap": True},
    )
    assert enabled.status_code == 200
    assert enabled.json()["showOnMap"] is True

    disabled = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"showOnMap": False},
    )
    assert disabled.status_code == 200
    assert disabled.json()["showOnMap"] is False

    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE profiles SET show_on_map = FALSE WHERE account_id = :account_id"),
            {"account_id": candidate_id},
        )
        db.commit()
    finally:
        generator.close()
    assert candidate_id not in {item["id"] for item in _map_query(client).json()["items"]}


def test_map_results_are_paginated_without_collapsing_overlapping_users(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    profile_ids = {_create_candidate(client, show_on_map=True) for _ in range(101)}

    first_page = _map_query(client)
    assert first_page.status_code == 200
    first_payload = first_page.json()
    assert len(first_payload["items"]) == 100
    assert first_payload["nextCursor"] == 100
    assert len({item["id"] for item in first_payload["items"]}) == 100
    assert len({(item["latitude"], item["longitude"]) for item in first_payload["items"]}) == 1

    second_page = _map_query(client, cursor=first_payload["nextCursor"])
    assert second_page.status_code == 200
    second_payload = second_page.json()
    assert len(second_payload["items"]) == 1
    assert second_payload["nextCursor"] is None
    assert first_payload["items"][0]["id"] != second_payload["items"][0]["id"]
    assert {
        item["id"] for item in first_payload["items"] + second_payload["items"]
    } == profile_ids


def test_map_empty_results_and_radius_validation(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)

    empty = _map_query(client)
    assert empty.status_code == 200
    assert empty.json() == {"items": [], "nextCursor": None}

    invalid_radius = _map_query(client, radiusKm=201)
    assert invalid_radius.status_code == 422

    invalid_cursor = _map_query(client, cursor=1_000_001)
    assert invalid_cursor.status_code == 422

    invalid_interest = _map_query(client, interests="x" * 101)
    assert invalid_interest.status_code == 422
