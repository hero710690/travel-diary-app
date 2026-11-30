"""Request/response models for AI gap suggestions (補空檔推薦)."""
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from .health_check import HealthCheckItem

GapCategory = Literal["all", "sight", "cafe", "shopping", "food", "wishlist"]


class GapWishlistPlace(BaseModel):
    """A place the user saved on the planning page (wishlist / selected places)."""
    place_id: str
    name: str
    lat: float
    lng: float
    interest: Optional[int] = Field(default=None, ge=1, le=5)  # hearts the user gave it
    rating: Optional[float] = None
    rating_count: int = 0


class GapSuggestionRequest(BaseModel):
    day: int = Field(..., ge=1)
    items: List[HealthCheckItem] = Field(default_factory=list, max_length=40)  # the day as currently shown
    after_item_id: Optional[str] = None   # item before the gap
    before_item_id: Optional[str] = None  # item after the gap
    start: str                            # "HH:MM" gap start (end of the previous item)
    end: str                              # "HH:MM" gap end (start of the next item)
    category: GapCategory = "all"
    wishlist: List[GapWishlistPlace] = Field(default_factory=list, max_length=50)
    language: str = "zh-TW"


class GapTravel(BaseModel):
    minutes: int
    mode: str        # walk / transit / drive
    estimated: bool


class GapSuggestion(BaseModel):
    place_id: str
    name: str
    address: str = ""
    lat: float
    lng: float
    rating: Optional[float] = None
    rating_count: int = 0
    type_label: Optional[str] = None      # e.g. 咖啡廳, localized by Google
    primary_type: Optional[str] = None
    start: str                            # "HH:MM" suggested arrival
    duration: int                         # suggested stay in minutes
    travel_in: Optional[GapTravel] = None   # from the previous item
    travel_out: Optional[GapTravel] = None  # to the next item
    hours_today: Optional[str] = None     # e.g. "09:30–17:30"; None = no data
    warnings: List[str] = Field(default_factory=list)
    reason: str = ""
    from_wishlist: bool = False
    interest: Optional[int] = None


class GapSuggestionResponse(BaseModel):
    day: int
    date: Optional[str] = None
    weekday: Optional[str] = None
    start: str
    end: str
    category: GapCategory
    suggestions: List[GapSuggestion] = Field(default_factory=list)
    message: Optional[str] = None  # why there are no suggestions, if any
    ai_used: bool = False
