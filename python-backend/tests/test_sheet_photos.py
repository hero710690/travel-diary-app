"""Tests for the itinerary sheet photo endpoint. Firestore and Google are mocked."""
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.routes import shared
from app.services.maps_service import PlacePhoto

REAL = "ChIJ8T1GpMGOGGARDYGSgpooDWw"


def trip(expires_in_days=10):
    return {
        "id": "t1",
        "share_links": [{"token": "tok", "expires_at": (datetime.utcnow() + timedelta(days=expires_in_days)).isoformat()}],
        "itinerary": [
            {"place": {"place_id": REAL}},
            {"place": {"place_id": REAL}},                       # duplicate looked up once
            {"place": {"place_id": "bus_1732939200000_long_id"}},  # fake ids are skipped
            {"place": {"place_id": "NoPhotoPlaceIdxxxxxxxxxx"}},
            {"custom_title": "no place"},
        ],
    }


@pytest.fixture
def client():
    from app.main import app
    return TestClient(app)


def mock_db(trips):
    docs = [SimpleNamespace(to_dict=lambda t=t: t) for t in trips]
    db = mock.MagicMock()
    db.collection.return_value.get.return_value = docs
    return mock.patch.object(shared.firestore_client, "db", db, create=True)


def test_returns_photos_for_trip_places_with_cdn_cache(client):
    async def photo(pid, width, c):
        return PlacePhoto(url=f"https://lh3.googleusercontent.com/{pid}", attribution="A") if pid == REAL else None

    with mock_db([trip()]), mock.patch.object(shared.maps_service, "get_place_photo", side_effect=photo) as p, \
         mock.patch.object(shared.maps_service, "place_photo_settled", return_value=True):   # "no photo" is a definite answer
        r = client.get("/api/v1/shared/tok/photos")
    assert r.status_code == 200
    assert r.json() == {"photos": {REAL: {"url": f"https://lh3.googleusercontent.com/{REAL}", "attribution": "A"}}}
    assert "s-maxage" in r.headers["cache-control"]
    assert sorted(call.args[0] for call in p.call_args_list) == sorted([REAL, "NoPhotoPlaceIdxxxxxxxxxx"])


def test_unknown_or_expired_share_is_404(client):
    with mock_db([trip(expires_in_days=-1)]):
        assert client.get("/api/v1/shared/tok/photos").status_code == 404
    with mock_db([trip()]):
        assert client.get("/api/v1/shared/other/photos").status_code == 404


def test_failed_lookup_is_not_kept_in_the_cdn(client):
    async def photo(pid, width, c):
        return PlacePhoto(url="u", attribution=None) if pid == REAL else None

    with mock_db([trip()]), mock.patch.object(shared.maps_service, "get_place_photo", side_effect=photo), \
         mock.patch.object(shared.maps_service, "place_photo_settled", return_value=False):   # e.g. Google timed out
        r = client.get("/api/v1/shared/tok/photos?v=abc")
    assert r.status_code == 200 and REAL in r.json()["photos"]
    assert r.headers["cache-control"] == "no-store"
