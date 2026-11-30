"""Request/response models for AI rain plans (雨天備案). Planning aid only; nothing is stored."""
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from .gap_suggestion import GapTravel
from .health_check import HealthCheckItem

Exposure = Literal["outdoor", "partly", "indoor", "unknown"]


class RainPlanRequest(BaseModel):
    day: int = Field(..., ge=1)
    items: List[HealthCheckItem] = Field(default_factory=list, max_length=40)  # the day as currently shown
    language: str = "zh-TW"


class DayForecast(BaseModel):
    date: str
    description: Optional[str] = None     # e.g. 多雲短暫有雨
    condition: Optional[str] = None       # e.g. CLOUDY_WITH_BRIEF_RAIN
    rain_probability: Optional[int] = None
    max_temp: Optional[float] = None
    min_temp: Optional[float] = None
    rainy: bool = False                   # rain/snow likely enough to plan around


class RainAlternative(BaseModel):
    place_id: str
    name: str
    address: str = ""
    lat: float
    lng: float
    rating: Optional[float] = None
    rating_count: int = 0
    type_label: Optional[str] = None
    primary_type: Optional[str] = None
    hours_today: Optional[str] = None
    travel_from_original: Optional[GapTravel] = None
    warnings: List[str] = Field(default_factory=list)
    reason: str = ""


class RainItemPlan(BaseModel):
    item_id: str
    title: str
    time: str
    duration: int
    exposure: Exposure
    note: str = ""                        # why it is (not) affected by rain
    alternatives: List[RainAlternative] = Field(default_factory=list)


class RainPlanResponse(BaseModel):
    day: int
    date: Optional[str] = None
    weekday: Optional[str] = None
    forecast: Optional[DayForecast] = None
    forecast_message: Optional[str] = None  # why there is no forecast
    items: List[RainItemPlan] = Field(default_factory=list)
    ai_used: bool = False
