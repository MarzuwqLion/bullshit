from __future__ import annotations

import base64
import re

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from pydantic import SecretStr

from app.config import Settings, get_settings
from app.ports import VisionTranscriberPort
from app.prompts import VISION_EXTRACTION_SYSTEM_PROMPT, VISION_EXTRACTION_USER_PROMPT
from app.schemas import ExtractedInput


def _normalize_whitespace(text: str) -> str:
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


class OpenAIVisionTranscriber:
    """Extraction-only GPT-4o Vision adapter implementing VisionTranscriberPort."""

    def __init__(self, settings: Settings | None = None) -> None:
        cfg = settings or get_settings()
        if not cfg.openai_api_key:
            raise ValueError("OPENAI_API_KEY is required for screenshot extraction.")
        self._llm = ChatOpenAI(
            model=cfg.openai_vision_model,
            api_key=SecretStr(cfg.openai_api_key),
            temperature=0,
        )

    async def transcribe_image(self, data_uri: str) -> str:
        messages = [
            SystemMessage(content=VISION_EXTRACTION_SYSTEM_PROMPT),
            HumanMessage(
                content=[
                    {"type": "text", "text": VISION_EXTRACTION_USER_PROMPT},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ]
            ),
        ]
        response = await self._llm.ainvoke(messages)
        return response.content if isinstance(response.content, str) else str(response.content)


def extract_from_text(raw_text: str) -> ExtractedInput:
    """Normalize raw text input without running any evaluation logic."""
    normalized = _normalize_whitespace(raw_text)
    if not normalized:
        raise ValueError("Input text cannot be empty after normalization.")
    return ExtractedInput(
        input_type="text",
        extracted_text=normalized,
        raw_char_count=len(raw_text),
    )


async def extract_from_image(
    image_bytes: bytes,
    mime_type: str,
    settings: Settings | None = None,
    transcriber: VisionTranscriberPort | None = None,
) -> ExtractedInput:
    """Extract clean claim-bearing text from a screenshot using a VisionTranscriberPort.

    Decoupled from verification so layout noise never leaks into evaluation.
    """
    if not image_bytes:
        raise ValueError("Uploaded image is empty.")

    cfg = settings or get_settings()
    adapter: VisionTranscriberPort = transcriber or OpenAIVisionTranscriber(settings=cfg)

    b64_image = base64.b64encode(image_bytes).decode("utf-8")
    data_uri = f"data:{mime_type};base64,{b64_image}"

    raw_content = await adapter.transcribe_image(data_uri)
    normalized = _normalize_whitespace(raw_content)
    if not normalized:
        raise ValueError("Vision model could not extract any readable text from the screenshot.")

    return ExtractedInput(
        input_type="screenshot",
        extracted_text=normalized,
        raw_char_count=len(raw_content),
    )
