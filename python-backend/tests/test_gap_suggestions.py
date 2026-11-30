"""Tests for AI gap suggestions. Google APIs and Gemini are mocked; no network calls."""
from datetime import date
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.models.gap_suggestion import GapSuggestionRequest, GapWishlistPlace
from app.models.health_check import HealthCheckItem
from app.services import gap_suggestion_service as gs
from app.services.maps_service import NearbyPlace, PlaceHours, Travel

START = "2026-12-14"  # Monday, so Day 2 = Tuesday 2026-12-15


def hours(open_h, close_h, days=range(7)):
    return PlaceHours("OPERATIONAL", [{"open": {"day": d, "hour": open_h, "minute": 0},
                                       "close": {"day": d, "hour": close_h, "minute": 0}} for d in days])


def place(pid, name, lat, lng, primary="cafe", rating=4.5, count=1000, h=None):
    return NearbyPlace(place_id=pid, name=name, address="", lat=lat, lng=lng, rating=rating, rating_count=count,
                       primary_type=primary, type_label=primary, hours=h or hours(9, 21))


NEARBY = [
    place("cafe1", "Cafe One", 35.7140, 139.7950),
    place("museum1", "Museum", 35.7170, 139.7800, primary="museum", h=hours(9, 14)),        # closes 14:00
    place("cinema", "Cinema", 35.7150, 139.7900, primary="movie_theater"),                  # excluded type
    place("lowrated", "Meh", 35.7150, 139.7900, rating=3.6),                                 # too low
    place("mondayonly", "Closed Tue", 35.7150, 139.7900, h=hours(9, 21, days=[1])),          # closed that day
    place("in_trip", "Already planned", 35.7150, 139.7900),
]

RESTAURANTS = [
    place("ramen", "Ramen", 35.7145, 139.7940, primary="ramen_restaurant", rating=4.3, count=800, h=hours(11, 22)),
    place("burger", "Burger", 35.7145, 139.7940, primary="fast_food_restaurant"),             # excluded type
]

ITEMS = [
    HealthCheckItem(id="a", title="淺草寺", time="11:00", duration=120, lat=35.7148, lng=139.7967),
    HealthCheckItem(id="b", title="博物館", time="15:30", duration=90, lat=35.7188, lng=139.7765),
    HealthCheckItem(id="c", title="X", time="18:00", duration=60, place_id="in_trip"),
]


def request(**kw):
    base = dict(day=2, items=ITEMS, after_item_id="a", before_item_id="b", start="13:00", end="15:30")
    return GapSuggestionRequest(**{**base, **kw})


@pytest.fixture
def maps():
    async def nearby(center, radius, types, language, client):
        return RESTAURANTS if types == gs.FOOD_TYPES else NEARBY

    async def travel(a, b, client):
        return Travel(minutes=10, mode="walk", estimated=False)

    async def place_hours(pid, client):
        return hours(10, 20)

    with mock.patch.object(gs.maps_service, "search_nearby", side_effect=nearby) as n, \
         mock.patch.object(gs.maps_service, "get_travel", side_effect=travel), \
         mock.patch.object(gs.maps_service, "get_place_hours", side_effect=place_hours):
        yield n


# ---------- helpers ----------

def test_search_area_between_two_anchors_and_around_one():
    center, radius = gs.search_area((35.0, 139.0), (35.02, 139.0), 120)
    assert center == pytest.approx((35.01, 139.0)) and 1000 <= radius <= 5000
    center, radius = gs.search_area(None, (35.0, 139.0), 120)
    assert center == (35.0, 139.0) and radius == 800 + 120 * 12


def test_category_filter():
    assert gs.category_allows("coffee_shop", "cafe")
    assert not gs.category_allows("movie_theater", "cafe")
    assert not gs.category_allows("restaurant", "cafe")
    assert gs.category_allows("ramen_restaurant", "food")
    assert not gs.category_allows("ramen_restaurant", "sight")
    assert gs.category_allows("buddhist_temple", "all")


def test_fit_respects_travel_and_closing_time():
    on = date(2026, 12, 15)
    c = gs.Candidate(place=place("m", "M", 0, 0, primary="museum", h=hours(9, 14)),
                     travel_in=Travel(20, "transit", False), travel_out=Travel(10, "walk", False))
    assert gs.fit_into_gap(c, 13 * 60, 15 * 60 + 30, on, True, True)
    assert gs.fmt(c.start) == "13:20" and c.duration == 40  # closes 14:00
    assert any("14:00 關門" in w for w in c.warnings)

    late = gs.Candidate(place=place("x", "X", 0, 0, h=hours(16, 22)), travel_in=Travel(5, "walk", False))
    assert not gs.fit_into_gap(late, 13 * 60, 15 * 60 + 30, on, True, True)  # opens after the gap

    opens_later = gs.Candidate(place=place("y", "Y", 0, 0, h=hours(14, 22)), travel_in=Travel(5, "walk", False),
                               travel_out=Travel(5, "walk", False))
    assert gs.fit_into_gap(opens_later, 13 * 60, 16 * 60, on, True, True)
    assert gs.fmt(opens_later.start) == "14:00" and "14:00 才開門" in opens_later.warnings


def test_format_hours():
    assert gs.format_hours([(0, 1440)]) == "24 小時營業"
    assert gs.format_hours([(570, 1050)]) == "09:30–17:30"
    assert gs.format_hours([(1200, 1560)]) == "20:00–02:00"


# ---------- full flow ----------

@pytest.mark.asyncio
async def test_suggestions_are_real_open_and_fit(maps):
    resp = await gs.run_gap_suggestions(request(), START, "Tokyo", use_ai=False)
    ids = [s.place_id for s in resp.suggestions]
    assert resp.weekday == "週二" and resp.ai_used is False
    assert ids[0] == "cafe1"                                  # ranking is kept; the meal slot only adds a restaurant
    assert "ramen" in ids                                     # 13:00-15:30 covers lunch
    assert set(ids) <= {"cafe1", "museum1", "ramen"}         # 13:00-15:30 covers lunch, so a restaurant may appear
    for s in resp.suggestions:
        assert gs.parse_hhmm(s.start) >= 13 * 60 + 10           # after travelling from the previous item
        assert gs.parse_hhmm(s.start) + s.duration + 10 <= 15 * 60 + 30
        assert s.reason                                         # rule-based reason
    museum = next(s for s in resp.suggestions if s.place_id == "museum1")
    assert museum.warnings and museum.hours_today == "09:00–14:00"


@pytest.mark.asyncio
async def test_wishlist_first_and_only_wishlist_filter(maps):
    wish = [GapWishlistPlace(place_id="wish1", name="Wish", lat=35.7160, lng=139.7880, interest=5, rating=4.2,
                             rating_count=50)]
    resp = await gs.run_gap_suggestions(request(wishlist=wish), START, "Tokyo", use_ai=False)
    assert resp.suggestions[0].place_id == "wish1" and resp.suggestions[0].from_wishlist
    assert "5 顆心" in resp.suggestions[0].reason

    calls = maps.call_count
    resp = await gs.run_gap_suggestions(request(wishlist=wish, category="wishlist"), START, "Tokyo", use_ai=False)
    assert [s.place_id for s in resp.suggestions] == ["wish1"]
    assert maps.call_count == calls  # wishlist filter doesn't call Nearby Search

    resp = await gs.run_gap_suggestions(request(wishlist=wish, category="cafe"), START, "Tokyo", use_ai=False)
    assert "wish1" not in [s.place_id for s in resp.suggestions]  # unknown type: not shown under a category


@pytest.mark.asyncio
async def test_short_gap_and_no_location(maps):
    resp = await gs.run_gap_suggestions(request(end="13:30"), START, "Tokyo", use_ai=False)
    assert resp.suggestions == [] and resp.message
    resp = await gs.run_gap_suggestions(request(after_item_id="c", before_item_id=None), START, "Tokyo", use_ai=False)
    assert resp.suggestions == [] and "位置" in resp.message


@pytest.mark.asyncio
async def test_gemini_picks_are_validated(maps):
    picks = gs._AiPicks(picks=[gs._AiPick(place_id="ghost", reason="made up"),
                               gs._AiPick(place_id="museum1", reason="離下一站很近"),
                               gs._AiPick(place_id="museum1", reason="duplicate")])
    with mock.patch.object(gs, "generate_structured", mock.AsyncMock(return_value=picks)):
        resp = await gs.run_gap_suggestions(request(), START, "Tokyo")
    assert resp.ai_used and [(s.place_id, s.reason) for s in resp.suggestions] == [("museum1", "離下一站很近")]


@pytest.mark.asyncio
async def test_gemini_failure_falls_back(maps):
    with mock.patch.object(gs, "generate_structured", mock.AsyncMock(side_effect=gs.GeminiError("boom"))):
        resp = await gs.run_gap_suggestions(request(), START, "Tokyo")
    assert resp.ai_used is False and resp.suggestions[0].place_id == "cafe1"


# ---------- endpoint ----------

def test_endpoint(maps):
    from app.main import app
    from app.routes import ai as ai_routes
    from app.routes.auth import get_current_user

    trip = SimpleNamespace(start_date=START, end_date="2026-12-18", duration=5, destination="Tokyo")
    service = SimpleNamespace(get_trip_by_id=mock.AsyncMock(return_value=trip))
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", email="u@example.com")
    try:
        with mock.patch.object(ai_routes, "get_trip_service", return_value=service), \
             mock.patch.object(gs, "pick_with_gemini", mock.AsyncMock(return_value=None)):
            c = TestClient(app)
            body = request().model_dump()
            r = c.post("/api/v1/trips/t1/ai/gap-suggestions", json=body)
            assert r.status_code == 200 and r.json()["suggestions"][0]["place_id"] == "cafe1"
            assert c.post("/api/v1/trips/t1/ai/gap-suggestions", json={**body, "day": 9}).status_code == 422
    finally:
        app.dependency_overrides.clear()
    assert TestClient(app).post("/api/v1/trips/t1/ai/gap-suggestions", json=body).status_code == 401


# ---------- meals ----------

def test_meal_window_detection():
    assert gs.meal_in_gap(10 * 60, 13 * 60)[2] == "午餐"
    assert gs.meal_in_gap(13 * 60, 15 * 60 + 30)[2] == "午餐"      # 13:00-14:00 overlaps an hour
    assert gs.meal_in_gap(13 * 60 + 30, 17 * 60) is None            # only 30 min of lunch
    assert gs.meal_in_gap(17 * 60, 20 * 60)[2] == "晚餐"


@pytest.mark.asyncio
async def test_all_includes_a_restaurant_at_meal_time_and_seats_it_sensibly(maps):
    resp = await gs.run_gap_suggestions(request(start="10:00", end="13:30"), START, "Tokyo", use_ai=False)
    ramen = next(s for s in resp.suggestions if s.place_id == "ramen")
    assert ramen.start == "11:30" and "才開門" not in " ".join(ramen.warnings)  # not 10:10, and no bogus warning
    assert "burger" not in [s.place_id for s in resp.suggestions]
    assert maps.call_count == 2                                     # attractions + restaurants


@pytest.mark.asyncio
async def test_no_restaurant_search_outside_meal_time(maps):
    resp = await gs.run_gap_suggestions(request(start="14:30", end="17:00"), START, "Tokyo", use_ai=False)
    assert "ramen" not in [s.place_id for s in resp.suggestions] and maps.call_count == 1


def test_diversify_drops_second_branch_and_second_restaurant_in_all():
    def cand(pid, name, primary):
        return gs.Candidate(place=place(pid, name, 0, 0, primary=primary))
    ichiran1, ichiran2 = cand("i1", "一蘭 澀谷店", "ramen_restaurant"), cand("i2", "一蘭 新宿店", "ramen_restaurant")
    sushi, park, cafe = cand("s", "壽司", "sushi_restaurant"), cand("p", "公園", "park"), cand("c", "咖啡", "cafe")
    picks = gs.diversify([(ichiran1, "a"), (ichiran2, "b"), (sushi, "c")], [park, cafe], "all")
    assert [c.place.place_id for c, _ in picks] == ["i1", "p", "c"]
    picks = gs.diversify([(ichiran1, "a"), (ichiran2, "b"), (sushi, "c")], [], "food")
    assert [c.place.place_id for c, _ in picks] == ["i1", "s"]  # restaurant filter: several restaurants, one per chain
