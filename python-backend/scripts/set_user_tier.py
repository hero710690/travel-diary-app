"""Set a user's AI usage tier (free / friend / admin) in Firestore.

Usage (from python-backend/, with ADC for the project):
    python -m scripts.set_user_tier someone@example.com friend
"""
import sys

from google.cloud import firestore

from app.services.ai_quota_service import TIER_DAILY_POINTS

PROJECT = "jean-project-492204"


def main() -> None:
    if len(sys.argv) != 3 or sys.argv[2] not in TIER_DAILY_POINTS:
        sys.exit(f"usage: python -m scripts.set_user_tier <email> <{'|'.join(TIER_DAILY_POINTS)}>")
    email, tier = sys.argv[1], sys.argv[2]
    db = firestore.Client(project=PROJECT)
    docs = list(db.collection("users").where("email", "==", email).limit(2).stream())
    if len(docs) != 1:
        sys.exit(f"expected exactly one user with that email, found {len(docs)}")
    docs[0].reference.update({"tier": tier})
    limit = TIER_DAILY_POINTS[tier]
    print(f"{email} is now '{tier}' ({'unlimited' if limit is None else f'{limit} points/day'})")


if __name__ == "__main__":
    main()
