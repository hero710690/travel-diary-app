"""Gemini client (Vertex AI) authenticated with Application Default Credentials.

No API key is used. Credentials are resolved by ADC:
- Cloud Run: the attached service account (travel-diary-run-sa), which needs roles/aiplatform.user
- Local dev: `gcloud auth application-default login`
"""
from functools import lru_cache
from typing import Optional, Type, TypeVar

from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ValidationError

from ..core.config import settings

T = TypeVar("T", bound=BaseModel)


class GeminiError(Exception):
    """Raised when a Gemini request fails or returns an unusable response."""


@lru_cache(maxsize=1)
def get_client() -> genai.Client:
    # Created once per process and reused; google-auth caches and refreshes the access token.
    return genai.Client(
        vertexai=True,
        project=settings.GCP_PROJECT_ID,
        location=settings.GEMINI_LOCATION,
    )


async def _generate(prompt: str, config: types.GenerateContentConfig, model: Optional[str]) -> types.GenerateContentResponse:
    try:
        return await get_client().aio.models.generate_content(
            model=model or settings.GEMINI_MODEL,
            contents=prompt,
            config=config,
        )
    except errors.APIError as e:
        raise GeminiError(f"Gemini request failed ({e.code} {e.status}): {e.message}") from e


async def generate_text(
    prompt: str,
    *,
    system_instruction: Optional[str] = None,
    model: Optional[str] = None,
    temperature: float = 0.7,
) -> str:
    """Return a plain-text answer for the prompt."""
    config = types.GenerateContentConfig(system_instruction=system_instruction, temperature=temperature)
    resp = await _generate(prompt, config, model)
    if not resp.text:
        raise GeminiError("Gemini returned an empty response")
    return resp.text


async def generate_structured(
    prompt: str,
    schema: Type[T],
    *,
    system_instruction: Optional[str] = None,
    model: Optional[str] = None,
    temperature: float = 0.2,
    thinking_budget: Optional[int] = None,
) -> T:
    """Return the answer parsed into the given Pydantic model (JSON mode with a response schema).

    `thinking_budget` caps the model's thinking tokens (0 = off); lower is faster. None = model default.
    """
    config = types.GenerateContentConfig(
        system_instruction=system_instruction,
        temperature=temperature,
        response_mime_type="application/json",
        response_schema=schema,
        thinking_config=types.ThinkingConfig(thinking_budget=thinking_budget) if thinking_budget is not None else None,
    )
    resp = await _generate(prompt, config, model)
    if isinstance(resp.parsed, schema):
        return resp.parsed
    try:
        return schema.model_validate_json(resp.text or "")
    except ValidationError as e:
        raise GeminiError(f"Gemini response did not match {schema.__name__}: {e}") from e
