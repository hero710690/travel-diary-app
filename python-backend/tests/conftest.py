import os
import sys
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("DATABASE_TYPE", "firestore")

# The Firestore client is created at import time; stub it so tests need no GCP credentials.
_firestore_patch = mock.patch("google.cloud.firestore.Client")
_firestore_patch.start()
