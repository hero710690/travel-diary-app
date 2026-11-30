"""Daily AI quota by tier."""
from datetime import datetime
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.services import ai_quota_service as q
from app.services import health_check_service, gap_suggestion_service
from app.models.health_check import HealthCheckResponse
from app.models.gap_suggestion import GapSuggestionResponse


def test_limits_and_reset_time():
    assert q.daily_limit("free") == 20 and q.daily_limit("friend") == 100 and q.daily_limit("admin") is None
    assert q.daily_limit("made-up") == 20 and q.daily_limit(None) == 20
    now = datetime(2026, 12, 1, 23, 30, tzinfo=q.QUOTA_TZ)
    assert q.seconds_until_reset(now) == 30 * 60
    assert q.today_key("u1", now) == ("u1_2026-12-01", "2026-12-01")


@pytest.fixture
def api():
    from app.main import app
    from app.routes import ai as ai_routes
    from app.routes.auth import get_current_user

    user = SimpleNamespace(id="u1", email="u@example.com", tier="free")
    trip = SimpleNamespace(start_date="2026-12-05", end_date="2026-12-09", duration=5, destination="Tokyo")
    service = SimpleNamespace(get_trip_by_id=mock.AsyncMock(return_value=trip))
    app.dependency_overrides[get_current_user] = lambda: user
    health = mock.AsyncMock(return_value=HealthCheckResponse(day=1))
    gaps = mock.AsyncMock(return_value=GapSuggestionResponse(day=1, start="10:00", end="12:00", category="all"))
    with mock.patch.object(ai_routes, "get_trip_service", return_value=service), \
         mock.patch.object(ai_routes, "run_health_check", health), \
         mock.patch.object(ai_routes, "run_gap_suggestions", gaps):
        yield SimpleNamespace(client=TestClient(app), user=user, health=health)
    app.dependency_overrides.clear()


HEALTH = ("/api/v1/trips/t1/ai/health-check", {"day": 1, "items": []})
GAP = ("/api/v1/trips/t1/ai/gap-suggestions", {"day": 1, "items": [], "start": "10:00", "end": "12:00"})


def test_free_tier_runs_out_by_points(api, usage_store):
    codes = [api.client.post(HEALTH[0], json=HEALTH[1]).status_code for _ in range(7)]
    assert codes == [200] * 6 + [429]                     # 6 x 3 points = 18 of 20
    assert api.client.post(GAP[0], json=GAP[1]).status_code == 200   # 1 point -> 19
    assert api.client.post(GAP[0], json=GAP[1]).status_code == 200   # 20
    r = api.client.post(GAP[0], json=GAP[1])
    assert r.status_code == 429 and "額度已用完" in r.json()["detail"] and int(r.headers["retry-after"]) > 0
    assert sum(usage_store.points.values()) == 20


def test_tiers_and_no_charge_for_rejected_or_failed_requests(api, usage_store):
    assert api.client.post(HEALTH[0], json={**HEALTH[1], "day": 99}).status_code == 422   # invalid day: not charged
    api.health.side_effect = RuntimeError("Google down")
    with pytest.raises(RuntimeError):
        api.client.post(HEALTH[0], json=HEALTH[1])
    assert sum(usage_store.points.values()) == 0                                          # failure refunded
    api.health.side_effect = None

    api.user.tier = "admin"
    assert all(api.client.post(HEALTH[0], json=HEALTH[1]).status_code == 200 for _ in range(40))
    api.user.tier = "friend"
    usage_store.points.clear()
    assert [api.client.post(HEALTH[0], json=HEALTH[1]).status_code for _ in range(34)][-2:] == [200, 429]  # 33 x 3 = 99


def test_quota_storage_failure_does_not_block(api, usage_store):
    with mock.patch.object(usage_store, "consume", side_effect=RuntimeError("firestore down")):
        assert api.client.post(HEALTH[0], json=HEALTH[1]).status_code == 200
