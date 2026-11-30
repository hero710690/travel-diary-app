"""AI gap suggestions (補空檔推薦): what to do between two itinerary items.

1. Candidates come from Google (Places Nearby Search around the items before/after the gap) and the user's
   wishlist. Nothing is invented: every suggestion is a real Google place.
2. Each candidate is fitted into the gap with real travel times (Routes API) and that day's opening hours.
3. Gemini picks the best few for this trip and explains why. If Gemini fails, the top-ranked ones are returned
   with rule-based reasons.
"""
import asyncio
import json
import logging
import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import httpx
from pydantic import BaseModel, Field

from ..models.gap_suggestion import GapSuggestion, GapSuggestionRequest, GapSuggestionResponse, GapTravel
from . import maps_service
from .gemini_service import GeminiError, generate_structured
from .health_check_service import (
    MODE_ZH,
    SKIP_TYPES,
    TRANSPORT_TYPES,
    WEEKDAYS_ZH,
    estimate_minutes,
    fmt,
    open_intervals,
    parse_hhmm,
    trip_date,
)
from .maps_service import NearbyPlace, PlaceHours, Travel, haversine_km

logger = logging.getLogger(__name__)

GEMINI_TIMEOUT_SECONDS = 20
MAX_SUGGESTIONS = 3
MAX_ROUTED = 6           # candidates that get real Routes API travel times
MIN_STAY = 30            # minutes; shorter visits are not worth suggesting
MIN_GAP = 45

SIGHT_TYPES = ["tourist_attraction", "museum", "art_gallery", "park", "historical_landmark"]
CAFE_TYPES = ["cafe", "coffee_shop", "bakery", "tea_house", "dessert_shop"]
SHOPPING_TYPES = ["shopping_mall", "department_store", "market", "book_store", "clothing_store", "gift_shop"]
FOOD_TYPES = ["restaurant"]
CATEGORY_TYPES = {
    "sight": SIGHT_TYPES,
    "cafe": CAFE_TYPES,
    "shopping": SHOPPING_TYPES,
    "food": FOOD_TYPES,
    "all": SIGHT_TYPES + CAFE_TYPES + SHOPPING_TYPES,
}
# Nearby Search also matches secondary types (a cinema tagged "cafe"); these primary types are never suggested.
EXCLUDED_PRIMARY = {
    "lodging", "hotel", "fast_food_restaurant", "convenience_store", "service", "parking", "gas_station",
    "train_station", "subway_station", "transit_station", "bus_station", "movie_theater", "supermarket",
    "grocery_store", "pharmacy", "atm", "bank",
}
CAFE_PRIMARY = set(CAFE_TYPES) | {"ice_cream_shop", "confectionery", "chocolate_shop", "juice_shop"}
FOOD_PRIMARY_SUFFIX = "restaurant"
STAY_BY_TYPE = {
    "cafe": 45, "coffee_shop": 45, "bakery": 30, "tea_house": 45, "dessert_shop": 40, "ice_cream_shop": 30,
    "museum": 90, "art_gallery": 75, "zoo": 120, "aquarium": 90, "amusement_park": 150, "park": 60,
    "shopping_mall": 75, "department_store": 75, "market": 60, "book_store": 45, "clothing_store": 45,
    "sculpture": 20, "monument": 20, "plaza": 20, "observation_deck": 60,
}
DEFAULT_STAY = 60
# (window start, window end, label, earliest sensible seating) - restaurants are only suggested at meal times
MEAL_WINDOWS = [(11 * 60, 14 * 60, "午餐", 11 * 60 + 30), (17 * 60 + 30, 21 * 60, "晚餐", 18 * 60)]
MIN_MEAL_OVERLAP = 45
MEAL_SLOTS_IN_ALL = 2    # of the MAX_ROUTED candidates, how many restaurants when "all" covers a meal
MIN_RATING, MIN_RATING_COUNT = 4.0, 100

LatLng = Tuple[float, float]


@dataclass
class Candidate:
    place: NearbyPlace
    from_wishlist: bool = False
    interest: Optional[int] = None
    score: float = 0.0
    travel_in: Optional[Travel] = None
    travel_out: Optional[Travel] = None
    start: int = 0
    duration: int = 0
    hours_today: Optional[str] = None
    warnings: List[str] = field(default_factory=list)


# ---------- helpers ----------

def _coords(item) -> Optional[LatLng]:
    return (item.lat, item.lng) if item and item.lat is not None and item.lng is not None else None


def search_area(prev: Optional[LatLng], nxt: Optional[LatLng], gap_minutes: int) -> Tuple[LatLng, int]:
    """Center and radius (m) to search: around the midpoint of both anchors, or around the only one."""
    if prev and nxt:
        center = ((prev[0] + nxt[0]) / 2, (prev[1] + nxt[1]) / 2)
        radius = haversine_km(prev, nxt) * 500 + 1200
    else:
        center = prev or nxt
        radius = 800 + gap_minutes * 12
    return center, int(max(1000, min(radius, 5000)))


def category_allows(primary_type: Optional[str], category: str) -> bool:
    if primary_type in EXCLUDED_PRIMARY:
        return False
    if category == "cafe":
        return primary_type in CAFE_PRIMARY
    if category == "food":
        return bool(primary_type) and primary_type.endswith(FOOD_PRIMARY_SUFFIX)
    if category in ("sight", "shopping", "all"):
        return not (primary_type or "").endswith(FOOD_PRIMARY_SUFFIX)
    return True


def is_restaurant(primary_type: Optional[str]) -> bool:
    return bool(primary_type) and primary_type.endswith(FOOD_PRIMARY_SUFFIX) and primary_type not in EXCLUDED_PRIMARY


def meal_in_gap(gap_start: int, gap_end: int) -> Optional[Tuple[int, int, str, int]]:
    """The lunch/dinner window the gap covers (at least MIN_MEAL_OVERLAP minutes of it), if any."""
    for window in MEAL_WINDOWS:
        if min(gap_end, window[1]) - max(gap_start, window[0]) >= MIN_MEAL_OVERLAP:
            return window
    return None


def suggested_stay(primary_type: Optional[str]) -> int:
    return STAY_BY_TYPE.get(primary_type or "", DEFAULT_STAY)


def format_hours(intervals: List[Tuple[int, int]]) -> str:
    if intervals == [(0, 24 * 60)]:
        return "24 小時營業"
    def clock(m: int) -> str:
        m %= 24 * 60
        return f"{m // 60:02d}:{m % 60:02d}"
    return "、".join(f"{clock(s)}–{clock(e)}" for s, e in intervals)


def prelim_score(c: Candidate, prev: Optional[LatLng], nxt: Optional[LatLng]) -> float:
    p = c.place
    detour = sum(haversine_km(a, (p.lat, p.lng)) for a in (prev, nxt) if a)
    if prev and nxt:
        detour -= haversine_km(prev, nxt)
    score = ((p.rating or 4.0) - 3.5) * 2 + math.log10(max(p.rating_count, 1)) - 0.6 * detour
    if c.from_wishlist:
        score += 3 + (c.interest or 3)
    return score


def fit_into_gap(c: Candidate, gap_start: int, gap_end: int, on, has_prev: bool, has_next: bool,
                 meal: Optional[Tuple[int, int, str, int]] = None) -> bool:
    """Set start/duration/warnings from travel times and opening hours. False if it doesn't fit."""
    t_in = c.travel_in.minutes if c.travel_in and has_prev else 0
    t_out = c.travel_out.minutes if c.travel_out and has_next else 0
    arrive = gap_start + t_in
    leave_by = gap_end - t_out if has_next else gap_end
    if meal and is_restaurant(c.place.primary_type) and arrive < meal[3] <= leave_by - MIN_STAY:
        arrive = meal[3]  # don't seat people for lunch at 10:15 just because the gap starts early
    want = suggested_stay(c.place.primary_type)

    hours = c.place.hours
    if hours.business_status and hours.business_status != "OPERATIONAL":
        return False
    windows = [(arrive, leave_by)]
    if hours.periods and on:
        intervals = open_intervals(hours.periods, on)
        if not intervals:
            return False  # closed that weekday
        c.hours_today = format_hours(intervals)
        windows = [(max(arrive, s), min(leave_by, e)) for s, e in intervals]
    elif on:
        c.warnings.append("Google 沒有營業時間資料，出發前再確認")

    start, end = max(windows, key=lambda w: w[1] - w[0])
    start = math.ceil(start / 5) * 5
    available = end - start
    if available < MIN_STAY:
        return False
    c.start = start
    c.duration = min(want, available // 5 * 5)
    if start > arrive + 10:
        c.warnings.append(f"{fmt(start)} 才開門")
    if available < want:
        closes_early = end < leave_by
        c.warnings.append(f"{fmt(end)} 關門，只能待 {c.duration} 分鐘" if closes_early
                          else f"這個空檔只夠待 {c.duration} 分鐘（建議 {want} 分鐘）")
    return True


def rule_reason(c: Candidate) -> str:
    parts = []
    if c.from_wishlist:
        parts.append(f"你在願望清單給了 {c.interest} 顆心" if c.interest else "在你的願望清單上")
    if c.place.rating:
        parts.append(f"評分 {c.place.rating}（{c.place.rating_count:,} 則評論）")
    if c.travel_in:
        parts.append(f"{MODE_ZH.get(c.travel_in.mode, c.travel_in.mode)} {c.travel_in.minutes} 分鐘就到")
    return "、".join(parts)


def to_suggestion(c: Candidate, reason: str) -> GapSuggestion:
    def travel(t: Optional[Travel]) -> Optional[GapTravel]:
        return GapTravel(minutes=t.minutes, mode=t.mode, estimated=t.estimated) if t else None
    p = c.place
    return GapSuggestion(place_id=p.place_id, name=p.name, address=p.address, lat=p.lat, lng=p.lng,
                         rating=p.rating, rating_count=p.rating_count, type_label=p.type_label,
                         primary_type=p.primary_type, start=fmt(c.start), duration=c.duration,
                         travel_in=travel(c.travel_in), travel_out=travel(c.travel_out), hours_today=c.hours_today,
                         warnings=c.warnings, reason=reason, from_wishlist=c.from_wishlist, interest=c.interest)


# ---------- Gemini ----------

def _travel_text(t: Optional[Travel]) -> Optional[str]:
    if not t:
        return None
    return f"{MODE_ZH.get(t.mode, t.mode)} {t.minutes} 分鐘" + ("（估計）" if t.estimated else "")


def _chain_key(name: str) -> str:
    """'一蘭 澀谷店' and '一蘭 新宿中央東口店' are the same chain."""
    return (name.split() or [name])[0].lower()


def diversify(picks: List[Tuple["Candidate", str]], fallback: List["Candidate"], category: str,
              limit: int = MAX_SUGGESTIONS) -> List[Tuple["Candidate", str]]:
    """No two branches of one chain; in "all", at most one restaurant. Refill from `fallback` in rank order."""
    chosen: List[Tuple[Candidate, str]] = []
    def ok(c: Candidate) -> bool:
        if any(_chain_key(x.place.name) == _chain_key(c.place.name) or x is c for x, _ in chosen):
            return False
        return not (category == "all" and is_restaurant(c.place.primary_type)
                    and any(is_restaurant(x.place.primary_type) for x, _ in chosen))
    for c, reason in picks:
        if len(chosen) < limit and ok(c):
            chosen.append((c, reason))
    for c in fallback:
        if len(chosen) < limit and ok(c):
            chosen.append((c, rule_reason(c)))
    return chosen


class _AiPick(BaseModel):
    place_id: str
    reason: str


class _AiPicks(BaseModel):
    picks: List[_AiPick] = Field(default_factory=list)


def _system_instruction(language: str) -> str:
    return (
        "你是旅遊行程規劃助手。使用者行程中有一段空檔，系統已經從 Google 找出可以在這段時間去、"
        "而且時間排得進去的候選地點（附評分、交通時間、建議停留時間）。\n"
        f"請挑出最適合這趟行程的最多 {MAX_SUGGESTIONS} 個，依推薦程度排序，每個寫一句推薦理由（40 字內）。\n"
        "挑選原則：願望清單上的地點優先；跟這天已經安排的類型做出變化（例如一整天都是寺廟，可以推咖啡廳或購物）；"
        "交通時間短、停留時間足夠的優先；有警告（快關門、只能待很短）的往後排。\n"
        "如果空檔涵蓋用餐時段（gap.covers_meal），而這天的行程看起來還沒安排那一餐，推薦一間餐廳（最多一間）並在理由中提到；"
        "已經有安排用餐就不要推餐廳。同一家連鎖店只推一間。\n"
        "理由只能根據提供的資料，不要編造地點特色、價格或營業資訊。place_id 必須來自候選清單。\n"
        f"所有文字使用 {language}。"
    )


async def pick_with_gemini(cands: List[Candidate], req: GapSuggestionRequest, destination: str, on,
                           timeline: List[dict], meal: Optional[str] = None) -> Optional[List[Tuple[Candidate, str]]]:
    payload = {
        "destination": destination,
        "date": on.isoformat() if on else None,
        "weekday": WEEKDAYS_ZH[on.weekday()] if on else None,
        "gap": {"start": req.start, "end": req.end, "covers_meal": meal},
        "day_items": timeline,
        "candidates": [{
            "place_id": c.place.place_id, "name": c.place.name, "type": c.place.type_label,
            "rating": c.place.rating, "rating_count": c.place.rating_count,
            "travel_in": _travel_text(c.travel_in),
            "travel_out": _travel_text(c.travel_out),
            "start": fmt(c.start), "stay_minutes": c.duration, "hours_today": c.hours_today,
            "warnings": c.warnings, "wishlist_hearts": c.interest if c.from_wishlist else None,
        } for c in cands],
    }
    try:
        result = await asyncio.wait_for(
            generate_structured(json.dumps(payload, ensure_ascii=False), _AiPicks,
                                system_instruction=_system_instruction(req.language)),
            timeout=GEMINI_TIMEOUT_SECONDS,
        )
    except (GeminiError, asyncio.TimeoutError) as e:
        logger.warning("Gap suggestion Gemini pick skipped: %s", e)
        return None
    except Exception as e:  # never fail the request because of AI ranking
        logger.warning("Gap suggestion Gemini pick failed: %s", e)
        return None

    by_id = {c.place.place_id: c for c in cands}
    picked, seen = [], set()
    for p in result.picks:
        c = by_id.get(p.place_id)
        if c and p.place_id not in seen and p.reason.strip():
            picked.append((c, p.reason.strip()[:80]))
            seen.add(p.place_id)
        if len(picked) == MAX_SUGGESTIONS:
            break
    return picked or None


# ---------- entry point ----------

async def run_gap_suggestions(req: GapSuggestionRequest, start_date: str, destination: str,
                              use_ai: bool = True) -> GapSuggestionResponse:
    on = trip_date(start_date, req.day)
    base = dict(day=req.day, date=on.isoformat() if on else None,
                weekday=WEEKDAYS_ZH[on.weekday()] if on else None,
                start=req.start, end=req.end, category=req.category)
    gap_start, gap_end = parse_hhmm(req.start), parse_hhmm(req.end)
    if gap_start is None or gap_end is None or gap_end - gap_start < MIN_GAP:
        return GapSuggestionResponse(**base, message=f"空檔不到 {MIN_GAP} 分鐘，排不進新的行程。")

    by_id = {i.id: i for i in req.items}
    prev, nxt = _coords(by_id.get(req.after_item_id)), _coords(by_id.get(req.before_item_id))
    if not prev and not nxt:
        return GapSuggestionResponse(**base, message="空檔前後的行程都沒有位置資料，沒辦法找附近的地點。")

    center, radius = search_area(prev, nxt, gap_end - gap_start)
    in_trip = {i.place_id for i in req.items if i.place_id}
    cands: Dict[str, Candidate] = {}

    async with httpx.AsyncClient(timeout=10) as client:
        # Wishlist places: all of them for the wishlist filter, nearby ones otherwise
        wishlist = [w for w in req.wishlist if w.place_id not in in_trip]
        if req.category != "wishlist":
            wishlist = [w for w in wishlist if haversine_km(center, (w.lat, w.lng)) * 1000 <= radius * 1.5]
        wishlist = sorted(wishlist, key=lambda w: haversine_km(center, (w.lat, w.lng)))[:MAX_ROUTED]
        wish_hours = await asyncio.gather(*(maps_service.get_place_hours(w.place_id, client) for w in wishlist))
        for w, hours in zip(wishlist, wish_hours):
            place = NearbyPlace(place_id=w.place_id, name=w.name, address="", lat=w.lat, lng=w.lng, rating=w.rating,
                                rating_count=w.rating_count, primary_type=None, type_label="願望清單",
                                hours=hours or PlaceHours(None, None))
            cands[w.place_id] = Candidate(place=place, from_wishlist=True, interest=w.interest)

        meal = meal_in_gap(gap_start, gap_end)
        if req.category != "wishlist":
            # "all" also looks for restaurants when the gap covers lunch or dinner
            searches = [(req.category, CATEGORY_TYPES[req.category])]
            if req.category == "all" and meal:
                searches.append(("food", FOOD_TYPES))
            found = await asyncio.gather(*(maps_service.search_nearby(center, radius, types, req.language, client)
                                           for _, types in searches))
            for (category, _), nearby in zip(searches, found):
                for p in nearby:
                    if p.place_id in in_trip:
                        continue
                    if p.place_id in cands:  # wishlist place also found nearby: keep the richer Google data
                        cands[p.place_id].place = p
                        continue
                    if not category_allows(p.primary_type, category):
                        continue
                    if (p.rating or 0) < MIN_RATING or p.rating_count < MIN_RATING_COUNT:
                        continue
                    cands[p.place_id] = Candidate(place=p)

        if req.category not in ("all", "wishlist"):
            # A wishlist place only counts for a specific category when Nearby Search returned it for that category
            cands = {k: c for k, c in cands.items()
                     if not c.from_wishlist or (c.place.primary_type and category_allows(c.place.primary_type, req.category))}

        # Rank by a cheap straight-line estimate, then get real travel times only for the best few
        gap_len = gap_end - gap_start
        pool = []
        for c in cands.values():
            loc = (c.place.lat, c.place.lng)
            rough = sum(estimate_minutes(a, loc) for a in (prev, nxt) if a)
            if not c.from_wishlist and rough + MIN_STAY > gap_len:
                continue
            c.score = prelim_score(c, prev, nxt)
            pool.append(c)
        pool.sort(key=lambda c: -c.score)
        if req.category == "all" and meal:
            food = [c for c in pool if is_restaurant(c.place.primary_type)][:MEAL_SLOTS_IN_ALL]
            pool = food + [c for c in pool if c not in food][:MAX_ROUTED - len(food)]
        else:
            pool = pool[:MAX_ROUTED]

        legs = []
        for c in pool:
            loc = (c.place.lat, c.place.lng)
            legs.append(maps_service.get_travel(prev, loc, client) if prev else asyncio.sleep(0, None))
            legs.append(maps_service.get_travel(loc, nxt, client) if nxt else asyncio.sleep(0, None))
        results = await asyncio.gather(*legs)
        for idx, c in enumerate(pool):
            c.travel_in, c.travel_out = results[2 * idx], results[2 * idx + 1]

    fitted = [c for c in pool if fit_into_gap(c, gap_start, gap_end, on, bool(prev), bool(nxt), meal)]
    fitted.sort(key=lambda c: (c.duration < suggested_stay(c.place.primary_type), -c.score))  # full stays first
    if not fitted:
        msg = ("願望清單裡沒有這天排得進這個空檔的地點。" if req.category == "wishlist"
               else "附近沒有找到這段時間有營業、而且來得及去的地點，可以換個類別試試。")
        return GapSuggestionResponse(**base, message=msg)

    picks = None
    if use_ai:
        timeline = [{"title": i.title, "type": i.type, "time": i.time, "duration": i.duration}
                    for i in sorted(req.items, key=lambda i: i.time)
                    if i.type not in SKIP_TYPES and i.type not in TRANSPORT_TYPES]
        picks = await pick_with_gemini(fitted, req, destination, on, timeline, meal[2] if meal else None)
    ai_used = picks is not None
    if picks:
        # Refill only what the diversity rules removed, back to the number Gemini picked
        picks = diversify(picks, fitted, req.category, limit=len(picks))
    else:
        picks = diversify([], fitted, req.category)
        restaurant = next((c for c in fitted if is_restaurant(c.place.primary_type)), None)
        if (req.category == "all" and meal and restaurant and picks
                and not any(is_restaurant(c.place.primary_type) for c, _ in picks)):
            # Without AI, make sure a meal slot gets one restaurant (it replaces the lowest-ranked pick)
            picks = picks[:MAX_SUGGESTIONS - 1] + [(restaurant, rule_reason(restaurant))]
    return GapSuggestionResponse(**base, suggestions=[to_suggestion(c, r) for c, r in picks], ai_used=ai_used)
