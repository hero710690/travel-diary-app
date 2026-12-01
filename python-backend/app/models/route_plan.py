"""Request/response models for the suggested route of one day (單日建議路徑)."""
from typing import Dict, List, Optional

from pydantic import BaseModel, Field

from .health_check import HealthCheckItem


class RoutePoint(BaseModel):
    id: str
    title: str
    lat: float
    lng: float


class DayRouteRequest(BaseModel):
    day: int = Field(..., ge=1)
    items: List[HealthCheckItem] = Field(default_factory=list, max_length=40)
    start_point: Optional[RoutePoint] = None     # where the day starts, e.g. last night's hotel
    end_point: Optional[RoutePoint] = None       # where it ends, e.g. tonight's hotel
    locked_item_ids: Optional[List[str]] = None  # items that keep their time; None = default (meals)
    language: str = "zh-TW"


class RouteStop(BaseModel):
    item_id: str
    title: str
    time: str                     # "HH:MM"
    end: str
    locked: bool = False          # keeps its time (meal, transport, user-locked, or no location)
    lat: Optional[float] = None
    lng: Optional[float] = None
    note: Optional[str] = None    # e.g. "等開門 15 分鐘"


class RouteLeg(BaseModel):
    from_id: str
    to_id: str
    minutes: int
    mode: str                     # walk / transit / drive
    estimated: bool = False
    polyline: Optional[str] = None  # encoded, along roads/rails (suggested route only)


class RoutePlan(BaseModel):
    stops: List[RouteStop] = Field(default_factory=list)
    legs: List[RouteLeg] = Field(default_factory=list)
    travel_minutes: int = 0
    wait_minutes: int = 0
    ends_at: Optional[str] = None
    problems: List[str] = Field(default_factory=list)


class DayRouteResponse(BaseModel):
    day: int
    date: Optional[str] = None
    weekday: Optional[str] = None
    start_point: Optional[RoutePoint] = None
    end_point: Optional[RoutePoint] = None
    current: RoutePlan
    suggested: Optional[RoutePlan] = None   # None when nothing better was found
    times: Dict[str, str] = Field(default_factory=dict)   # new start times to apply
    saved_minutes: int = 0
    locked_item_ids: List[str] = Field(default_factory=list)
    movable_item_ids: List[str] = Field(default_factory=list)
    skipped_item_ids: List[str] = Field(default_factory=list)  # no location: kept at their time
    message: Optional[str] = None
