"""Daily AI usage quota per user, by tier (AI features call paid Google APIs and Gemini).

Each AI request costs points (by how expensive it is to serve); each tier has a daily point budget that resets at
00:00 Taiwan time. Usage is counted in Firestore (`ai_usage/{user_id}_{date}`) inside a transaction, so it holds
across Cloud Run instances. The tier is the user's `tier` field, set by hand in Firestore (never by the user).
"""
import asyncio
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Optional, Protocol
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status

logger = logging.getLogger(__name__)

QUOTA_TZ = ZoneInfo("Asia/Taipei")
USAGE_COLLECTION = "ai_usage"

# Points per request, roughly proportional to the Google API + Gemini cost of serving it
FEATURE_COST = {
    "health_check": 3,
    "rain_plan": 3,
    "gap_suggestions": 1,
    "day_route": 1,       # Google travel times only, no Gemini
    "trip_check": 3,   # minimum; the whole-trip check passes its own cost (2 per day, max 15)
}
# Daily points per tier; None = unlimited. Unknown tiers get the free budget.
TIER_DAILY_POINTS = {
    "free": 20,
    "friend": 100,
    "admin": None,
}
DEFAULT_TIER = "free"


@dataclass
class QuotaResult:
    allowed: bool
    used: int        # points used today, including this request if allowed
    limit: Optional[int]


class UsageStore(Protocol):
    def consume(self, key: str, cost: int, limit: Optional[int], day: str, user_id: str) -> QuotaResult: ...
    def refund(self, key: str, cost: int) -> None: ...


class FirestoreUsageStore:
    """Check-and-increment in a Firestore transaction."""

    def __init__(self, db=None):
        self._db = db

    @property
    def db(self):
        if self._db is None:
            from ..database.firestore import firestore_client
            self._db = firestore_client.db
        return self._db

    def consume(self, key: str, cost: int, limit: Optional[int], day: str, user_id: str) -> QuotaResult:
        from google.cloud import firestore

        ref = self.db.collection(USAGE_COLLECTION).document(key)

        @firestore.transactional
        def run(transaction) -> QuotaResult:
            snapshot = ref.get(transaction=transaction)
            used = (snapshot.to_dict() or {}).get("points", 0) if snapshot.exists else 0
            if limit is not None and used + cost > limit:
                return QuotaResult(False, used, limit)
            transaction.set(ref, {"user_id": user_id, "date": day, "points": used + cost,
                                  "updated_at": datetime.utcnow().isoformat()}, merge=True)
            return QuotaResult(True, used + cost, limit)

        return run(self.db.transaction())

    def refund(self, key: str, cost: int) -> None:
        from google.cloud import firestore
        self.db.collection(USAGE_COLLECTION).document(key).update({"points": firestore.Increment(-cost)})


_store: UsageStore = FirestoreUsageStore()


def set_store(store: UsageStore) -> None:
    """Swap the storage backend (tests)."""
    global _store
    _store = store


def today_key(user_id: str, now: Optional[datetime] = None) -> tuple:
    day = (now or datetime.now(QUOTA_TZ)).astimezone(QUOTA_TZ).strftime("%Y-%m-%d")
    return f"{user_id}_{day}", day


def daily_limit(tier: Optional[str]) -> Optional[int]:
    return TIER_DAILY_POINTS.get(tier or DEFAULT_TIER, TIER_DAILY_POINTS[DEFAULT_TIER])


class AiQuota:
    """`async with AiQuota(user, "health_check"):` charges before the work and refunds if it fails."""

    def __init__(self, user, feature: str, cost: Optional[int] = None):
        self.user_id = str(user.id)
        self.tier = getattr(user, "tier", None) or DEFAULT_TIER
        self.cost = cost if cost is not None else FEATURE_COST[feature]
        self.key, self.day = today_key(self.user_id)
        self.charged = False

    async def __aenter__(self):
        limit = daily_limit(self.tier)
        try:
            result = await asyncio.to_thread(_store.consume, self.key, self.cost, limit, self.day, self.user_id)
        except Exception as e:  # quota storage down: don't block the feature, but log it
            logger.error("AI quota check failed, allowing request: %s", e)
            return self
        if not result.allowed:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"今天的 AI 額度已用完（每天 {limit} 點，已用 {result.used} 點），明天 00:00（台灣時間）重置。",
                headers={"Retry-After": str(seconds_until_reset())},
            )
        self.charged = True
        return self

    async def __aexit__(self, exc_type, exc, tb):
        if exc_type is not None and self.charged:
            try:
                await asyncio.to_thread(_store.refund, self.key, self.cost)
            except Exception as e:
                logger.error("AI quota refund failed: %s", e)
        return False


def seconds_until_reset(now: Optional[datetime] = None) -> int:
    now = (now or datetime.now(QUOTA_TZ)).astimezone(QUOTA_TZ)
    tomorrow = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return max(1, int((tomorrow - now).total_seconds()))
