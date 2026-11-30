"""Share links: expiry and password are enforced; only the owner can read a trip's share link (and its password)."""
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.routes import shared


def trip(password_protected=False, password="", expires_in_days=10, owner="owner"):
    return {
        "id": "t1", "user_id": owner, "title": "Tokyo", "itinerary": [],
        "share_links": [{
            "token": "tok",
            "expires_at": (datetime.utcnow() + timedelta(days=expires_in_days)).isoformat(),
            "settings": {"password_protected": password_protected, "password": password},
        }],
    }


def mock_db(t):
    db = mock.MagicMock()
    db.collection.return_value.get.return_value = [SimpleNamespace(to_dict=lambda: t)]
    db.collection.return_value.document.return_value.get.return_value = SimpleNamespace(exists=True, to_dict=lambda: t)
    return mock.patch.object(shared.firestore_client, "db", db, create=True)


@pytest.fixture
def client():
    from app.main import app
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_open_link_works_and_expired_link_is_404(client):
    with mock_db(trip()):
        assert client.get("/api/v1/shared/tok").json()["trip"]["title"] == "Tokyo"
    with mock_db(trip(expires_in_days=-1)):
        assert client.get("/api/v1/shared/tok").status_code == 404


@pytest.mark.parametrize("path", ["/api/v1/shared/tok", "/api/v1/shared/tok/photos"])
def test_password_is_required_and_checked(client, path):
    with mock_db(trip(password_protected=True, password="s3cret")), \
         mock.patch.object(shared.maps_service, "get_place_photo", mock.AsyncMock(return_value=None)):
        missing = client.get(path)
        wrong = client.get(path, params={"password": "nope"})
        right = client.get(path, params={"password": "s3cret"})
    assert (missing.status_code, missing.json()["detail"]) == (401, "Password required")
    assert (wrong.status_code, wrong.json()["detail"]) == (401, "Incorrect password")
    assert right.status_code == 200


def test_share_link_settings_are_owner_only(client):
    from app.main import app
    from app.routes.auth import get_current_user

    with mock_db(trip(password_protected=True, password="s3cret")):
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="someone-else", email="x@example.com")
        assert client.get("/api/v1/trips/t1/share").status_code == 403
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="owner", email="o@example.com")
        r = client.get("/api/v1/trips/t1/share")
    assert r.status_code == 200 and r.json()["token"] == "tok"
