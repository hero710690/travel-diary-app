"""Tests for AI rain plans. Google APIs and Gemini are mocked; no network calls."""
from datetime import date, timedelta
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.models.health_check import HealthCheckItem
from app.models.rain_plan import RainPlanRequest
from app.services import rain_plan_service as rp
from app.services.maps_service import DayWeather, NearbyPlace, PlaceHours, Travel

PARK_ID = "ChIJparkparkparkparkpark01"
TEMPLE_ID = "ChIJtempletempletemple0001"
MUSEUM_ID = "ChIJmuseummuseummuseum0001"


def hours(open_h, close_h, primary=None, types=None):
    return PlaceHours("OPERATIONAL", [{"open": {"day": d, "hour": open_h, "minute": 0},
                                       "close": {"day": d, "hour": close_h, "minute": 0}} for d in range(7)],
                      primary_type=primary, types=types)


PROFILES = {
    PARK_ID: hours(5, 23, "park"),
    TEMPLE_ID: hours(6, 17, "buddhist_temple"),
    MUSEUM_ID: hours(9, 17, "museum", ["museum", "tourist_attraction"]),  # secondary type must not make it outdoor
}


def place(pid, name, primary, rating=4.5, count=1000, h=None, lat=35.715, lng=139.774):
    return NearbyPlace(place_id=pid, name=name, address="", lat=lat, lng=lng, rating=rating, rating_count=count,
                       primary_type=primary, type_label=primary, hours=h or hours(9, 18))


INDOOR = [
    place("art", "Art Museum", "art_museum"),
    place("aquarium", "Aquarium", "aquarium", rating=4.3),
    place("office", "Cultural Agency", "association"),                    # not a place to visit
    place("ramen", "Ramen", "ramen_restaurant"),                          # restaurants aren't rain plans
    place("early", "Closes at noon", "museum", h=hours(9, 12)),           # closed for most of the slot
    place(MUSEUM_ID, "Already planned", "museum"),                        # in the trip
]


def items():
    return [
        HealthCheckItem(id="temple", title="淺草寺", time="09:00", duration=90, place_id=TEMPLE_ID, lat=35.7148, lng=139.7967),
        HealthCheckItem(id="park", title="上野公園", time="13:00", duration=120, place_id=PARK_ID, lat=35.7148, lng=139.7740),
        HealthCheckItem(id="museum", title="博物館", time="15:30", duration=90, place_id=MUSEUM_ID, lat=35.7188, lng=139.7765),
        HealthCheckItem(id="flight", title="BR 1", time="20:00", duration=120, type="flight"),
    ]


@pytest.fixture
def maps():
    async def profile(pid, client):
        return PROFILES.get(pid)

    async def nearby(center, radius, types, language, client):
        return INDOOR

    async def travel(a, b, client):
        return Travel(5, "walk", False)

    async def weather(point, on, language, client):
        return DayWeather("CLOUDY_WITH_BRIEF_RAIN", "多雲短暫有雨", "RAIN", 60, 18, 10)

    with mock.patch.object(rp.maps_service, "get_place_hours", side_effect=profile), \
         mock.patch.object(rp.maps_service, "search_nearby", side_effect=nearby) as n, \
         mock.patch.object(rp.maps_service, "get_travel", side_effect=travel), \
         mock.patch.object(rp.maps_service, "get_daily_forecast", side_effect=weather) as w:
        yield SimpleNamespace(nearby=n, weather=w)


def soon(days=3):
    """A trip start date so that Day 1 is `days` from today (inside the forecast window)."""
    return (date.today() + timedelta(days=days)).isoformat()


# ---------- helpers ----------

def test_classify_by_primary_type():
    assert rp.classify(PROFILES[PARK_ID]) == "outdoor"
    assert rp.classify(PROFILES[TEMPLE_ID]) == "partly"
    assert rp.classify(PROFILES[MUSEUM_ID]) == "indoor"
    assert rp.classify(PlaceHours(None, None, None, ["park", "point_of_interest"])) == "outdoor"
    assert rp.classify(None) == "unknown"


def test_rainy_threshold():
    assert rp.is_rainy(DayWeather("CLOUDY_WITH_BRIEF_RAIN", "", "RAIN", 60, 0, 0))
    assert not rp.is_rainy(DayWeather("CLOUDY", "", "NONE", 40, 0, 0))
    assert not rp.is_rainy(DayWeather("LIGHT_RAIN", "", "RAIN", 20, 0, 0))


# ---------- full flow ----------

@pytest.mark.asyncio
async def test_outdoor_items_get_open_indoor_alternatives(maps):
    resp = await rp.run_rain_plan(RainPlanRequest(day=1, items=items()), soon(), "Tokyo", use_ai=False)
    by_id = {i.item_id: i for i in resp.items}
    assert set(by_id) == {"temple", "park", "museum"}               # flights are skipped
    assert by_id["park"].exposure == "outdoor" and by_id["temple"].exposure == "partly"
    assert by_id["museum"].exposure == "indoor" and by_id["museum"].alternatives == []
    alt_ids = [a.place_id for a in by_id["park"].alternatives]
    assert alt_ids == ["art", "aquarium"]                           # no office, restaurant, early closer, planned place
    assert by_id["park"].alternatives[0].travel_from_original.minutes == 5
    assert by_id["park"].alternatives[0].reason
    assert resp.forecast.rainy and resp.forecast.rain_probability == 60 and resp.forecast_message is None


@pytest.mark.asyncio
async def test_forecast_only_within_ten_days(maps):
    far = (date.today() + timedelta(days=40)).isoformat()
    resp = await rp.run_rain_plan(RainPlanRequest(day=1, items=items()), far, "Tokyo", use_ai=False)
    assert resp.forecast is None and "10 天" in resp.forecast_message
    maps.weather.assert_not_called()
    assert any(i.alternatives for i in resp.items)                  # alternatives are prepared anyway


@pytest.mark.asyncio
async def test_gemini_can_correct_exposure_and_picks_are_validated(maps):
    ai = rp._AiRainPlan(items=[
        rp._AiItem(item_id="park", exposure="outdoor", note="公園會淋雨",
                   picks=[rp._AiPick(place_id="ghost", reason="x"), rp._AiPick(place_id="aquarium", reason="一樣看動物")]),
        rp._AiItem(item_id="temple", exposure="indoor", note="主要在室內", picks=[rp._AiPick(place_id="art", reason="y")]),
    ])
    with mock.patch.object(rp, "generate_structured", mock.AsyncMock(return_value=ai)):
        resp = await rp.run_rain_plan(RainPlanRequest(day=1, items=items()), soon(), "Tokyo")
    by_id = {i.item_id: i for i in resp.items}
    assert resp.ai_used
    assert [(a.place_id, a.reason) for a in by_id["park"].alternatives] == [("aquarium", "一樣看動物")]
    assert by_id["temple"].exposure == "indoor" and by_id["temple"].alternatives == []


@pytest.mark.asyncio
async def test_gemini_failure_falls_back(maps):
    with mock.patch.object(rp, "generate_structured", mock.AsyncMock(side_effect=rp.GeminiError("boom"))):
        resp = await rp.run_rain_plan(RainPlanRequest(day=1, items=items()), soon(), "Tokyo")
    park = next(i for i in resp.items if i.item_id == "park")
    assert resp.ai_used is False and [a.place_id for a in park.alternatives] == ["art", "aquarium"]


# ---------- endpoint ----------

def test_endpoint(maps):
    from app.main import app
    from app.routes import ai as ai_routes
    from app.routes.auth import get_current_user

    trip = SimpleNamespace(start_date=soon(), end_date=soon(5), duration=3, destination="Tokyo")
    service = SimpleNamespace(get_trip_by_id=mock.AsyncMock(return_value=trip))
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", email="u@example.com")
    body = {"day": 1, "items": [i.model_dump() for i in items()]}
    try:
        with mock.patch.object(ai_routes, "get_trip_service", return_value=service), \
             mock.patch.object(rp, "ask_gemini", mock.AsyncMock(return_value=None)):
            c = TestClient(app)
            r = c.post("/api/v1/trips/t1/ai/rain-plan", json=body)
            assert r.status_code == 200 and r.json()["forecast"]["rainy"] is True
            assert c.post("/api/v1/trips/t1/ai/rain-plan", json={**body, "day": 9}).status_code == 422
    finally:
        app.dependency_overrides.clear()
    assert TestClient(app).post("/api/v1/trips/t1/ai/rain-plan", json=body).status_code == 401
