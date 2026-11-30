import os
import sys
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("DATABASE_TYPE", "firestore")

# The Firestore client is created at import time; stub it so tests need no GCP credentials.
_firestore_patch = mock.patch("google.cloud.firestore.Client")
_firestore_patch.start()


import pytest  # noqa: E402


class MemoryUsageStore:
    """In-memory stand-in for the Firestore AI usage counter."""

    def __init__(self):
        self.points = {}

    def consume(self, key, cost, limit, day, user_id):
        from app.services.ai_quota_service import QuotaResult
        used = self.points.get(key, 0)
        if limit is not None and used + cost > limit:
            return QuotaResult(False, used, limit)
        self.points[key] = used + cost
        return QuotaResult(True, used + cost, limit)

    def refund(self, key, cost):
        self.points[key] = self.points.get(key, 0) - cost


@pytest.fixture(autouse=True)
def usage_store():
    from app.services import ai_quota_service
    store = MemoryUsageStore()
    ai_quota_service.set_store(store)
    yield store
