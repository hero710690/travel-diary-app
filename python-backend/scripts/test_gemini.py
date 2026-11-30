"""Check that Gemini on Vertex AI works through Application Default Credentials.

Prerequisites (once):
    gcloud auth application-default login
    gcloud auth application-default set-quota-project jean-project-492204

Run from python-backend/:
    python -m scripts.test_gemini
"""
import asyncio
import sys

from google.auth.exceptions import DefaultCredentialsError
from pydantic import BaseModel

from app.core.config import settings
from app.services.gemini_service import GeminiError, generate_structured, generate_text


class PlaceSuggestion(BaseModel):
    name: str
    reason: str
    suggested_minutes: int


async def main() -> int:
    print(f"project={settings.GCP_PROJECT_ID} location={settings.GEMINI_LOCATION} model={settings.GEMINI_MODEL}")
    try:
        text = await generate_text("用一句話介紹東京的淺草寺。")
        print(f"[text] {text.strip()}")

        suggestion = await generate_structured(
            "在東京澀谷站附近，推薦一個適合平日下午空出 2 小時去的地點。",
            PlaceSuggestion,
        )
        print(f"[structured] {suggestion.model_dump()}")
    except DefaultCredentialsError:
        print("No ADC credentials found. Run: gcloud auth application-default login")
        return 1
    except GeminiError as e:
        print(f"Gemini error: {e}")
        print("403 -> grant roles/aiplatform.user / enable aiplatform.googleapis.com; 404 -> check GEMINI_MODEL / GEMINI_LOCATION")
        return 1
    print("OK: Gemini via ADC is working")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
