"""Server-side Google Maps Platform calls (Places API (New), Routes API) authenticated with ADC.

Same credentials as Firestore/Gemini: the Cloud Run service account in production,
`gcloud auth application-default login` locally. No API key is used.
"""
import asyncio
import math
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import google.auth
import httpx
from google.auth.transport.requests import Request

PLACES_URL = "https://places.googleapis.com/v1/places/{place_id}"
ROUTE_MATRIX_URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix"
NEARBY_URL = "https://places.googleapis.com/v1/places:searchNearby"
_NEARBY_FIELDS = ",".join("places." + f for f in (
    "id", "displayName", "formattedAddress", "location", "rating", "userRatingCount", "primaryType",
    "primaryTypeDisplayName", "businessStatus", "regularOpeningHours.periods"))
_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]
_CACHE_TTL_SECONDS = 24 * 3600

LatLng = Tuple[float, float]


@dataclass
class PlaceHours:
    business_status: Optional[str]          # OPERATIONAL / CLOSED_TEMPORARILY / CLOSED_PERMANENTLY
    periods: Optional[List[Dict[str, Any]]]  # regularOpeningHours.periods; None = no hours data
    primary_type: Optional[str] = None       # e.g. park, museum (same Places SKU as the hours)
    types: Optional[List[str]] = None
    locality: Optional[str] = None           # city, e.g. Wien / Taito City
    admin_area: Optional[str] = None         # e.g. Tokyo / 京都府


@dataclass
class NearbyPlace:
    place_id: str
    name: str
    address: str
    lat: float
    lng: float
    rating: Optional[float]
    rating_count: int
    primary_type: Optional[str]
    type_label: Optional[str]
    hours: PlaceHours


@dataclass
class Travel:
    minutes: int
    mode: str        # walk / transit / drive
    estimated: bool  # True when transit time is estimated from driving time (e.g. Japan has no transit data)


class _AdcAuth:
    def __init__(self) -> None:
        self._creds = None
        self._lock = asyncio.Lock()

    async def headers(self) -> Dict[str, str]:
        async with self._lock:
            if self._creds is None:
                self._creds, _ = await asyncio.to_thread(google.auth.default, scopes=_SCOPES)
            if not self._creds.valid:
                await asyncio.to_thread(self._creds.refresh, Request())
        headers = {"Authorization": f"Bearer {self._creds.token}"}
        quota_project = getattr(self._creds, "quota_project_id", None)
        if quota_project:  # user credentials locally need an explicit billing project
            headers["X-Goog-User-Project"] = quota_project
        return headers


_auth = _AdcAuth()
_cache: Dict[Any, Tuple[float, Any]] = {}


def _cache_get(key: Any) -> Tuple[bool, Any]:
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < _CACHE_TTL_SECONDS:
        return True, hit[1]
    return False, None


def _cache_set(key: Any, value: Any) -> None:
    _cache[key] = (time.monotonic(), value)


def haversine_km(a: LatLng, b: LatLng) -> float:
    lat1, lng1, lat2, lng2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


async def get_place_hours(place_id: str, client: httpx.AsyncClient) -> Optional[PlaceHours]:
    """Opening hours for a Google place ID. Returns None when the place is unknown or the call fails."""
    key = ("place", place_id)
    found, cached = _cache_get(key)
    if found:
        return cached
    try:
        resp = await client.get(
            PLACES_URL.format(place_id=place_id),
            params={"languageCode": "zh-TW"},
            headers={**await _auth.headers(),
                     "X-Goog-FieldMask": "businessStatus,regularOpeningHours.periods,primaryType,types,addressComponents"},
        )
    except httpx.HTTPError:
        return None
    if resp.status_code in (400, 404):  # not a real Google place ID (e.g. custom item)
        _cache_set(key, None)
        return None
    if resp.status_code != 200:
        return None
    data = resp.json()
    components = {t: c.get("longText") for c in data.get("addressComponents") or [] for t in c.get("types", [])}
    result = PlaceHours(
        business_status=data.get("businessStatus"),
        periods=(data.get("regularOpeningHours") or {}).get("periods"),
        primary_type=data.get("primaryType"),
        types=data.get("types"),
        locality=components.get("locality") or components.get("postal_town"),
        admin_area=components.get("administrative_area_level_1"),
    )
    _cache_set(key, result)
    return result


@dataclass
class PlacePhoto:
    url: str                    # short-lived googleusercontent URL, safe to put in <img src>
    attribution: Optional[str]  # photographer name; Google requires showing it with the photo


def place_photo_settled(place_id: str, max_width: int) -> bool:
    """True when a photo lookup has a cached answer (a photo, or a definite "none"), False after a failed call."""
    return _cache_get(("photo", place_id, max_width))[0]


async def get_place_photo(place_id: str, max_width: int, client: httpx.AsyncClient) -> Optional[PlacePhoto]:
    """The first Google photo of a place (Places API (New) photos + media). None if none or the call fails."""
    key = ("photo", place_id, max_width)
    found, cached = _cache_get(key)
    if found:
        return cached
    try:
        headers = await _auth.headers()
        resp = await client.get(PLACES_URL.format(place_id=place_id), headers={**headers, "X-Goog-FieldMask": "photos"})
        if resp.status_code in (400, 404):
            _cache_set(key, None)
            return None
        if resp.status_code != 200:
            return None
        photos = resp.json().get("photos") or []
        if not photos:
            _cache_set(key, None)
            return None
        photo = photos[0]
        media = await client.get(f"https://places.googleapis.com/v1/{photo['name']}/media",
                                 params={"maxWidthPx": max_width, "skipHttpRedirect": "true"}, headers=headers)
    except (httpx.HTTPError, KeyError):
        return None
    if media.status_code != 200 or not media.json().get("photoUri"):
        return None
    authors = photo.get("authorAttributions") or []
    result = PlacePhoto(url=media.json()["photoUri"], attribution=(authors[0].get("displayName") if authors else None))
    _cache_set(key, result)
    return result


WEATHER_URL = "https://weather.googleapis.com/v1/forecast/days:lookup"


@dataclass
class DayWeather:
    condition: Optional[str]     # e.g. CLOUDY_WITH_BRIEF_RAIN
    description: Optional[str]   # localized, e.g. 多雲短暫有雨
    precip_type: Optional[str]   # RAIN / SNOW / NONE ...
    precip_percent: Optional[int]
    max_temp: Optional[float]
    min_temp: Optional[float]


async def get_daily_forecast(point: LatLng, on, language: str, client: httpx.AsyncClient) -> Optional[DayWeather]:
    """Google Weather daily forecast for a date (available up to 10 days ahead). None if not covered or failed."""
    # today's date in the key: the forecast is refreshed at least once a day
    key = ("weather", round(point[0], 2), round(point[1], 2), on.isoformat(), language, time.strftime("%Y-%m-%d"))
    found, cached = _cache_get(key)
    if found:
        return cached
    try:
        resp = await client.get(WEATHER_URL, params={
            "location.latitude": point[0], "location.longitude": point[1], "days": 10, "pageSize": 10,
            "languageCode": language,
        }, headers=await _auth.headers())
    except httpx.HTTPError:
        return None
    if resp.status_code != 200:
        return None
    result = None
    for d in resp.json().get("forecastDays", []):
        dd = d.get("displayDate") or {}
        if (dd.get("year"), dd.get("month"), dd.get("day")) != (on.year, on.month, on.day):
            continue
        part = d.get("daytimeForecast") or d.get("fullDayForecast") or {}
        cond, precip = part.get("weatherCondition") or {}, (part.get("precipitation") or {}).get("probability") or {}
        result = DayWeather(
            condition=cond.get("type"), description=(cond.get("description") or {}).get("text"),
            precip_type=precip.get("type"), precip_percent=precip.get("percent"),
            max_temp=(d.get("maxTemperature") or {}).get("degrees"), min_temp=(d.get("minTemperature") or {}).get("degrees"),
        )
        break
    _cache_set(key, result)
    return result


async def search_nearby(center: LatLng, radius_m: int, included_types: List[str], language: str,
                        client: httpx.AsyncClient) -> List[NearbyPlace]:
    """Popular places of the given types around a point (Places API (New) Nearby Search). Empty list on failure."""
    radius_m = int(max(100, min(radius_m, 50000)))
    key = ("nearby", round(center[0], 3), round(center[1], 3), radius_m, tuple(sorted(included_types)), language)
    found, cached = _cache_get(key)
    if found:
        return cached
    try:
        resp = await client.post(
            NEARBY_URL,
            json={"includedTypes": included_types, "maxResultCount": 20, "rankPreference": "POPULARITY",
                  "languageCode": language,
                  "locationRestriction": {"circle": {"center": {"latitude": center[0], "longitude": center[1]},
                                                     "radius": radius_m}}},
            headers={**await _auth.headers(), "X-Goog-FieldMask": _NEARBY_FIELDS},
        )
    except httpx.HTTPError:
        return []
    if resp.status_code != 200:
        return []
    places = []
    for p in resp.json().get("places", []):
        loc = p.get("location") or {}
        if not p.get("id") or "latitude" not in loc or "longitude" not in loc:
            continue
        places.append(NearbyPlace(
            place_id=p["id"],
            name=(p.get("displayName") or {}).get("text") or "",
            address=p.get("formattedAddress") or "",
            lat=loc["latitude"], lng=loc["longitude"],
            rating=p.get("rating"), rating_count=p.get("userRatingCount") or 0,
            primary_type=p.get("primaryType"),
            type_label=(p.get("primaryTypeDisplayName") or {}).get("text"),
            hours=PlaceHours(p.get("businessStatus"), (p.get("regularOpeningHours") or {}).get("periods")),
        ))
    _cache_set(key, places)
    return places


async def _matrix_minutes(origin: LatLng, dest: LatLng, mode: str, client: httpx.AsyncClient) -> Optional[int]:
    key = _route_key(origin, dest, mode)
    found, cached = _cache_get(key)
    if found:
        return cached

    def waypoint(p: LatLng) -> Dict[str, Any]:
        return {"waypoint": {"location": {"latLng": {"latitude": p[0], "longitude": p[1]}}}}

    try:
        resp = await client.post(
            ROUTE_MATRIX_URL,
            json={"origins": [waypoint(origin)], "destinations": [waypoint(dest)], "travelMode": mode},
            headers={**await _auth.headers(), "X-Goog-FieldMask": "duration,condition"},
        )
    except httpx.HTTPError:
        return None
    if resp.status_code != 200:
        return None
    elements = resp.json()
    element = elements[0] if isinstance(elements, list) and elements else {}
    minutes = None
    if element.get("condition") == "ROUTE_EXISTS" and str(element.get("duration", "")).endswith("s"):
        minutes = max(1, math.ceil(int(element["duration"][:-1]) / 60))
    _cache_set(key, minutes)
    return minutes


def _pick_travel(walk: Optional[int], transit: Optional[int]) -> Optional[Travel]:
    """Walk if short, else the faster of transit and a not-too-long walk. None = needs the driving fallback."""
    if walk is not None and walk <= 20:
        return Travel(walk, "walk", False)
    candidates = []
    if transit is not None:
        candidates.append(Travel(transit, "transit", False))
    if walk is not None and walk <= 30:
        candidates.append(Travel(walk, "walk", False))
    return min(candidates, key=lambda t: t.minutes) if candidates else None


def _drive_fallback(drive: Optional[int], walk: Optional[int]) -> Optional[Travel]:
    # No transit data (Google has none for Japan via API): estimate from driving time
    if drive is not None:
        return Travel(minutes=round(drive * 1.2 + 8), mode="transit", estimated=True)
    if walk is not None:
        return Travel(walk, "walk", False)
    return None


async def get_travel(origin: LatLng, dest: LatLng, client: httpx.AsyncClient) -> Optional[Travel]:
    """Realistic travel time between two points for a tourist: walk if short, else public transport."""
    if haversine_km(origin, dest) < 0.05:
        return Travel(minutes=1, mode="walk", estimated=False)
    walk, transit = await asyncio.gather(
        _matrix_minutes(origin, dest, "WALK", client),
        _matrix_minutes(origin, dest, "TRANSIT", client),
    )
    picked = _pick_travel(walk, transit)
    if picked:
        return picked
    return _drive_fallback(await _matrix_minutes(origin, dest, "DRIVE", client), walk)


def _route_key(origin: LatLng, dest: LatLng, mode: str) -> tuple:
    return ("route", round(origin[0], 4), round(origin[1], 4), round(dest[0], 4), round(dest[1], 4), mode)


async def _matrix_row(origin: LatLng, dests: List[LatLng], mode: str, client: httpx.AsyncClient) -> List[Optional[int]]:
    """Minutes from one origin to several destinations in one Route Matrix call (shares the per-pair cache)."""
    out: List[Optional[int]] = [None] * len(dests)
    missing = []
    for k, d in enumerate(dests):
        found, cached = _cache_get(_route_key(origin, d, mode))
        if found:
            out[k] = cached
        else:
            missing.append(k)
    if not missing:
        return out

    def waypoint(p: LatLng) -> Dict[str, Any]:
        return {"waypoint": {"location": {"latLng": {"latitude": p[0], "longitude": p[1]}}}}

    try:
        resp = await client.post(
            ROUTE_MATRIX_URL,
            json={"origins": [waypoint(origin)], "destinations": [waypoint(dests[k]) for k in missing], "travelMode": mode},
            headers={**await _auth.headers(), "X-Goog-FieldMask": "destinationIndex,duration,condition"},
        )
    except httpx.HTTPError:
        return out
    if resp.status_code != 200:
        return out
    got: Dict[int, Optional[int]] = {}
    for element in resp.json() if isinstance(resp.json(), list) else []:
        idx = element.get("destinationIndex", 0)
        minutes = None
        if element.get("condition") == "ROUTE_EXISTS" and str(element.get("duration", "")).endswith("s"):
            minutes = max(1, math.ceil(int(element["duration"][:-1]) / 60))
        got[idx] = minutes
    for pos, k in enumerate(missing):
        if pos in got:
            out[k] = got[pos]
            _cache_set(_route_key(origin, dests[k], mode), got[pos])
    return out


async def get_travel_matrix(points: List[LatLng], client: httpx.AsyncClient) -> Dict[Tuple[int, int], Travel]:
    """Travel between every pair of points, same rules as get_travel. Treated as symmetric to halve the cost:
    one Route Matrix row per origin covers only the points after it."""
    n = len(points)
    pairs = [(i, j) for i in range(n) for j in range(i + 1, n)]
    result: Dict[Tuple[int, int], Travel] = {}
    far = [(i, j) for i, j in pairs if haversine_km(points[i], points[j]) >= 0.05]
    for i, j in pairs:
        if (i, j) not in far:
            result[(i, j)] = Travel(1, "walk", False)

    async def rows(mode: str, wanted: List[Tuple[int, int]]) -> Dict[Tuple[int, int], Optional[int]]:
        by_origin: Dict[int, List[int]] = {}
        for i, j in wanted:
            by_origin.setdefault(i, []).append(j)
        origins = sorted(by_origin)
        answers = await asyncio.gather(*(_matrix_row(points[i], [points[j] for j in by_origin[i]], mode, client)
                                         for i in origins))
        return {(i, j): m for i, ans in zip(origins, answers) for j, m in zip(by_origin[i], ans)}

    walk = await rows("WALK", far)
    transit = await rows("TRANSIT", [p for p in far if walk.get(p) is None or walk[p] > 20])
    need_drive = []
    for p in far:
        picked = _pick_travel(walk.get(p), transit.get(p))
        if picked:
            result[p] = picked
        else:
            need_drive.append(p)
    drive = await rows("DRIVE", need_drive) if need_drive else {}
    for p in need_drive:
        travel = _drive_fallback(drive.get(p), walk.get(p))
        if travel:
            result[p] = travel
    return {**result, **{(j, i): t for (i, j), t in result.items()}}


ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes"
_POLYLINE_MODE = {"walk": "WALK", "transit": "TRANSIT", "drive": "DRIVE"}


async def get_route_polyline(origin: LatLng, dest: LatLng, mode: str, client: httpx.AsyncClient) -> Optional[str]:
    """Encoded polyline of the route along roads/rails for drawing on the map; None if Google has no route."""
    gmode = _POLYLINE_MODE.get(mode)
    if not gmode:
        return None
    key = ("polyline",) + _route_key(origin, dest, gmode)[1:]
    found, cached = _cache_get(key)
    if found:
        return cached

    def loc(p: LatLng) -> Dict[str, Any]:
        return {"location": {"latLng": {"latitude": p[0], "longitude": p[1]}}}

    try:
        resp = await client.post(
            ROUTES_URL,
            json={"origin": loc(origin), "destination": loc(dest), "travelMode": gmode},
            headers={**await _auth.headers(), "X-Goog-FieldMask": "routes.polyline.encodedPolyline"},
        )
    except httpx.HTTPError:
        return None
    if resp.status_code != 200:
        return None
    routes = resp.json().get("routes") or []
    line = (routes[0].get("polyline") or {}).get("encodedPolyline") if routes else None
    _cache_set(key, line)
    return line
