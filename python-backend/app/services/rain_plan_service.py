"""AI rain plans (雨天備案): indoor alternatives for the outdoor items of a day, plus the forecast when available.

1. Each item is classified outdoor / partly / indoor from its Google place type (Gemini refines unclear ones).
2. Outdoor items get real indoor places nearby (Places Nearby Search) that are open during the same slot.
3. Gemini picks up to two per item and explains why; if it fails, the top-ranked ones are used.
The Google Weather forecast is added when the date is within 10 days. Nothing is stored.
"""
import asyncio
import json
import logging
import math
from dataclasses import dataclass, field
from datetime import date
from typing import Dict, List, Optional, Tuple

import httpx
from pydantic import BaseModel, Field

from ..models.gap_suggestion import GapTravel
from ..models.rain_plan import DayForecast, RainAlternative, RainItemPlan, RainPlanRequest, RainPlanResponse
from . import maps_service
from .gap_suggestion_service import EXCLUDED_PRIMARY, MIN_RATING, MIN_RATING_COUNT, format_hours
from .gemini_service import GeminiError, generate_structured
from .health_check_service import (
    SKIP_TYPES,
    TRANSPORT_TYPES,
    WEEKDAYS_ZH,
    fmt,
    looks_like_place_id,
    open_intervals,
    parse_hhmm,
    trip_date,
)
from .maps_service import NearbyPlace, PlaceHours, haversine_km

logger = logging.getLogger(__name__)

GEMINI_TIMEOUT_SECONDS = 25
GEMINI_THINKING_BUDGET = 512  # classification + picking doesn't need long thinking; the default made it time out
FORECAST_DAYS = 10
MAX_PLANNED_ITEMS = 5      # outdoor items per day that get alternatives (bounds Google API calls)
CANDIDATES_PER_ITEM = 5    # sent to Gemini
ALTERNATIVES_PER_ITEM = 2
SEARCH_RADIUS_M = 1500
MIN_OVERLAP = 45           # minutes an alternative must be open during the item's slot

OUTDOOR_TYPES = {
    "park", "national_park", "state_park", "city_park", "garden", "botanical_garden", "zoo", "wildlife_park",
    "wildlife_refuge", "amusement_park", "water_park", "beach", "hiking_area", "campground", "marina",
    "playground", "ski_resort", "plaza", "farm", "picnic_ground", "golf_course", "dog_park", "adventure_sports_center",
    "barbecue_area", "off_roading_area", "cycling_park", "skateboard_park", "fishing_pond",
}
PARTLY_TYPES = {
    "tourist_attraction", "historical_landmark", "historical_place", "monument", "sculpture", "buddhist_temple",
    "shinto_shrine", "hindu_temple", "church", "mosque", "synagogue", "place_of_worship", "market", "observation_deck",
    "cultural_landmark", "landmark", "castle", "bridge", "night_market", "street",
}
INDOOR_SEARCH_TYPES = [
    "museum", "art_gallery", "aquarium", "shopping_mall", "department_store", "book_store", "amusement_center",
    "spa", "cafe", "tea_house",
]
INDOOR_VISIT_TYPES = set(INDOOR_SEARCH_TYPES) | {
    "coffee_shop", "dessert_shop", "planetarium", "observation_deck", "gift_shop", "video_arcade",
    "bowling_alley", "karaoke", "performing_arts_theater", "concert_hall", "library", "market", "food_court",
}


def classify(hours: Optional[PlaceHours]) -> str:
    """From the Google place type. The primary type decides (a museum also tagged tourist_attraction is indoor);
    secondary types are only used when there is no primary type."""
    if not hours or not (hours.primary_type or hours.types):
        return "unknown"
    for t in ([hours.primary_type] if hours.primary_type else list(hours.types or [])):
        if t in OUTDOOR_TYPES:
            return "outdoor"
        if t in PARTLY_TYPES:
            return "partly"
    return "indoor"


def is_visitor_place(primary_type: Optional[str]) -> bool:
    """Indoor places worth visiting instead (not offices, associations or chain stores)."""
    t = primary_type or ""
    return t in INDOOR_VISIT_TYPES or t.endswith("museum") or t.endswith("gallery")


def is_rainy(w: maps_service.DayWeather) -> bool:
    percent = w.precip_percent or 0
    wet_type = (w.precip_type or "NONE") != "NONE"
    wet_condition = any(k in (w.condition or "") for k in ("RAIN", "SHOWER", "THUNDER", "SNOW", "DRIZZLE"))
    return (wet_type and percent >= 50) or (wet_condition and percent >= 40)


@dataclass
class Slot:
    item_id: str
    title: str
    start: int
    end: int
    coords: Optional[Tuple[float, float]]
    exposure: str = "unknown"
    note: str = ""
    candidates: List["Option"] = field(default_factory=list)


@dataclass
class Option:
    place: NearbyPlace
    score: float
    distance_km: float
    hours_today: Optional[str] = None
    warnings: List[str] = field(default_factory=list)


def fit_option(p: NearbyPlace, slot: Slot, on: Optional[date]) -> Optional[Option]:
    """None if closed or open too little of the slot; otherwise hours and warnings for the slot."""
    if p.hours.business_status and p.hours.business_status != "OPERATIONAL":
        return None
    opt = Option(place=p, score=0.0, distance_km=haversine_km(slot.coords, (p.lat, p.lng)) if slot.coords else 0.0)
    if p.hours.periods and on:
        intervals = open_intervals(p.hours.periods, on)
        if not intervals:
            return None
        opt.hours_today = format_hours(intervals)
        overlap, best = 0, None
        for s, e in intervals:
            o = min(e, slot.end) - max(s, slot.start)
            if o > overlap:
                overlap, best = o, (s, e)
        needed = min(MIN_OVERLAP, slot.end - slot.start)
        if overlap < needed:
            return None
        if best[0] > slot.start + 10:
            opt.warnings.append(f"{fmt(best[0])} 才開門")
        if best[1] < slot.end - 10:
            opt.warnings.append(f"{fmt(best[1])} 關門，比原本的行程早結束")
    elif on:
        opt.warnings.append("Google 沒有營業時間資料，出發前再確認")
    opt.score = ((p.rating or 4.0) - 3.5) * 2 + math.log10(max(p.rating_count, 1)) - 0.8 * opt.distance_km
    return opt


def rule_reason(opt: Option) -> str:
    parts = [f"室內{('的' + opt.place.type_label) if opt.place.type_label else ''}"]
    if opt.place.rating:
        parts.append(f"評分 {opt.place.rating}（{opt.place.rating_count:,} 則評論）")
    parts.append(f"離原地點約 {opt.distance_km:.1f} 公里")
    return "、".join(parts)


# ---------- Gemini ----------

class _AiPick(BaseModel):
    place_id: str
    reason: str


class _AiItem(BaseModel):
    item_id: str
    exposure: str
    note: str = ""
    picks: List[_AiPick] = Field(default_factory=list)


class _AiRainPlan(BaseModel):
    items: List[_AiItem] = Field(default_factory=list)


def _system_instruction(language: str) -> str:
    return (
        "你是旅遊行程規劃助手，幫使用者準備雨天備案。輸入是一天的行程（含 Google 地點類型與系統初步判斷的 exposure）"
        "以及每個戶外行程附近、同一時段有營業的室內候選地點。\n"
        "對每個行程：\n"
        "1. exposure：outdoor（主要在戶外，下雨很受影響）、partly（部分戶外，例如寺廟境內、商店街）、indoor（室內，不受影響）。"
        "系統的判斷可能不準（例如 tourist_attraction 可能是室內展館），請依名稱修正。\n"
        "2. note：一句話（25 字內）說明下雨時的影響。\n"
        f"3. picks：outdoor 或 partly 的行程，從它的候選清單挑最多 {ALTERNATIVES_PER_ITEM} 個最適合的室內備案，"
        "依推薦程度排序，每個附 40 字內的理由（和原行程的性質相近者優先，例如公園→植物溫室或美術館、動物園→水族館）。"
        "indoor 的行程 picks 給空陣列。\n"
        "理由只能根據提供的資料，不要編造。place_id 必須來自該行程的候選清單。\n"
        f"所有文字使用 {language}。"
    )


async def ask_gemini(slots: List[Slot], forecast: Optional[DayForecast], destination: str, on: Optional[date],
                     language: str) -> Optional[_AiRainPlan]:
    payload = {
        "destination": destination,
        "date": on.isoformat() if on else None,
        "forecast": forecast.model_dump() if forecast else None,
        "items": [{
            "item_id": s.item_id, "title": s.title, "start": fmt(s.start), "end": fmt(s.end),
            "rule_exposure": s.exposure,
            "candidates": [{
                "place_id": o.place.place_id, "name": o.place.name, "type": o.place.type_label,
                "rating": o.place.rating, "distance_km": round(o.distance_km, 1), "hours_today": o.hours_today,
                "warnings": o.warnings,
            } for o in s.candidates],
        } for s in slots],
    }
    try:
        return await asyncio.wait_for(
            generate_structured(json.dumps(payload, ensure_ascii=False), _AiRainPlan,
                                system_instruction=_system_instruction(language),
                                thinking_budget=GEMINI_THINKING_BUDGET),
            timeout=GEMINI_TIMEOUT_SECONDS,
        )
    except (GeminiError, asyncio.TimeoutError) as e:
        logger.warning("Rain plan Gemini step skipped: %s", e)
    except Exception as e:  # never fail the request because of AI ranking
        logger.warning("Rain plan Gemini step failed: %s", e)
    return None


# ---------- entry point ----------

async def get_forecast(slots: List[Slot], on: Optional[date], language: str,
                       client: httpx.AsyncClient) -> Tuple[Optional[DayForecast], Optional[str]]:
    if not on:
        return None, None
    days_ahead = (on - date.today()).days
    if days_ahead < 0:
        return None, "這天已經過了，沒有天氣預報。"
    if days_ahead >= FORECAST_DAYS:
        return None, f"天氣預報要在出發前 {FORECAST_DAYS} 天內才看得到（還有 {days_ahead} 天），先把備案準備好。"
    anchor = next((s.coords for s in slots if s.coords), None)
    if not anchor:
        return None, "這天的行程沒有位置資料，查不到天氣預報。"
    w = await maps_service.get_daily_forecast(anchor, on, language, client)
    if not w:
        return None, "暫時取不到天氣預報。"
    return DayForecast(date=on.isoformat(), description=w.description, condition=w.condition,
                       rain_probability=w.precip_percent, max_temp=w.max_temp, min_temp=w.min_temp,
                       rainy=is_rainy(w)), None


async def run_rain_plan(req: RainPlanRequest, start_date: str, destination: str,
                        use_ai: bool = True) -> RainPlanResponse:
    on = trip_date(start_date, req.day)
    slots: List[Slot] = []
    for it in sorted(req.items, key=lambda i: i.time):
        start = parse_hhmm(it.time)
        if start is None or it.type in SKIP_TYPES or it.type in TRANSPORT_TYPES:
            continue
        coords = (it.lat, it.lng) if it.lat is not None and it.lng is not None else None
        if not coords and not looks_like_place_id(it):
            continue
        slots.append(Slot(item_id=it.id, title=it.title, start=start, end=start + max(it.duration, 15), coords=coords))
    base = dict(day=req.day, date=on.isoformat() if on else None, weekday=WEEKDAYS_ZH[on.weekday()] if on else None)
    if not slots:
        return RainPlanResponse(**base)

    by_id = {i.id: i for i in req.items}
    in_trip = {i.place_id for i in req.items if i.place_id}
    async with httpx.AsyncClient(timeout=10) as client:
        profiles = await asyncio.gather(*(
            maps_service.get_place_hours(by_id[s.item_id].place_id, client) if looks_like_place_id(by_id[s.item_id])
            else asyncio.sleep(0, None) for s in slots))
        for s, prof in zip(slots, profiles):
            s.exposure = classify(prof)

        # Alternatives for outdoor items first, then partly/unknown, within the per-day budget
        rank = {"outdoor": 0, "partly": 1, "unknown": 2}
        planned = sorted([s for s in slots if s.exposure in rank and s.coords], key=lambda s: rank[s.exposure])
        planned = planned[:MAX_PLANNED_ITEMS]
        (forecast, forecast_message), searches = await asyncio.gather(
            get_forecast(slots, on, req.language, client),
            asyncio.gather(*(maps_service.search_nearby(s.coords, SEARCH_RADIUS_M, INDOOR_SEARCH_TYPES, req.language,
                                                        client) for s in planned)),
        )
        for s, nearby in zip(planned, searches):
            options = []
            for p in nearby:
                if p.place_id in in_trip or p.primary_type in EXCLUDED_PRIMARY or not is_visitor_place(p.primary_type):
                    continue
                if (p.rating or 0) < MIN_RATING or p.rating_count < MIN_RATING_COUNT:
                    continue
                opt = fit_option(p, s, on)
                if opt:
                    options.append(opt)
            s.candidates = sorted(options, key=lambda o: -o.score)[:CANDIDATES_PER_ITEM]

        ai = await ask_gemini(slots, forecast, destination, on, req.language) if use_ai else None
        picks: Dict[str, List[Tuple[Option, str]]] = {}
        if ai:
            ai_by_id = {a.item_id: a for a in ai.items}
            for s in slots:
                a = ai_by_id.get(s.item_id)
                if not a:
                    continue
                if a.exposure in ("outdoor", "partly", "indoor"):
                    s.exposure = a.exposure
                s.note = a.note.strip()[:60]
                cand = {o.place.place_id: o for o in s.candidates}
                chosen = []
                for p in a.picks:
                    if p.place_id in cand and p.reason.strip() and p.place_id not in [c.place.place_id for c, _ in chosen]:
                        chosen.append((cand[p.place_id], p.reason.strip()[:80]))
                picks[s.item_id] = chosen[:ALTERNATIVES_PER_ITEM]
        for s in slots:
            if s.item_id not in picks and s.exposure in ("outdoor", "partly"):
                picks[s.item_id] = [(o, rule_reason(o)) for o in s.candidates[:ALTERNATIVES_PER_ITEM]]
            if s.exposure == "indoor":
                picks[s.item_id] = []

        # Real travel time from the original place, only for the alternatives actually shown
        shown = [(s, o) for s in slots for o, _ in picks.get(s.item_id, [])]
        travels = await asyncio.gather(*(maps_service.get_travel(s.coords, (o.place.lat, o.place.lng), client)
                                         for s, o in shown))
    travel_of = {(s.item_id, o.place.place_id): t for (s, o), t in zip(shown, travels)}

    items = []
    for s in slots:
        alts = []
        for o, reason in picks.get(s.item_id, []):
            t = travel_of.get((s.item_id, o.place.place_id))
            p = o.place
            alts.append(RainAlternative(
                place_id=p.place_id, name=p.name, address=p.address, lat=p.lat, lng=p.lng, rating=p.rating,
                rating_count=p.rating_count, type_label=p.type_label, primary_type=p.primary_type,
                hours_today=o.hours_today, warnings=o.warnings, reason=reason,
                travel_from_original=GapTravel(minutes=t.minutes, mode=t.mode, estimated=t.estimated) if t else None))
        note = s.note or {"outdoor": "主要在戶外，下雨會很受影響", "partly": "部分在戶外，下大雨時不好逛",
                          "indoor": "室內行程，下雨也沒關係", "unknown": ""}[s.exposure]
        items.append(RainItemPlan(item_id=s.item_id, title=s.title, time=fmt(s.start), duration=s.end - s.start,
                                  exposure=s.exposure, note=note, alternatives=alts))
    return RainPlanResponse(**base, forecast=forecast, forecast_message=forecast_message, items=items,
                            ai_used=ai is not None)
