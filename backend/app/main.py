from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import httpx
from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings, get_settings
from app.graph.workflow import build_verification_graph
from app.ingestion.extractor import extract_from_image, extract_from_text
from app.schemas import (
    ExtractedInput,
    HealthResponse,
    TextVerifyRequest,
    VerificationReport,
)

ALLOWED_IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp"}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB

settings = get_settings()

app = FastAPI(
    title="Bullshit Fact-Checking API",
    version=settings.pipeline_version,
    description="Hybrid GPT-4o + TypeSafe Jev + Tavily multi-agent fact-checking backend.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_verification_graph(cfg: Settings = Depends(get_settings)) -> Any:
    return build_verification_graph(settings=cfg)


ImageExtractorFn = Callable[[bytes, str], Awaitable[ExtractedInput]]


def get_image_extractor(cfg: Settings = Depends(get_settings)) -> ImageExtractorFn:
    async def _extract(image_bytes: bytes, mime_type: str) -> ExtractedInput:
        return await extract_from_image(image_bytes, mime_type, settings=cfg)

    return _extract


@app.get("/api/health", response_model=HealthResponse)
async def health(cfg: Settings = Depends(get_settings)) -> HealthResponse:
    return HealthResponse(
        status="ok",
        configured_providers={
            "openai": bool(cfg.openai_api_key),
            "tavily": bool(cfg.tavily_api_key),
            "typesafe": bool(cfg.typesafe_api_key),
        },
    )


async def _run_pipeline(graph: Any, extracted: ExtractedInput) -> VerificationReport:
    try:
        result = await graph.ainvoke(
            {
                "input_type": extracted.input_type,
                "extracted_text": extracted.extracted_text,
                "executed_nodes": [],
            }
        )
        return VerificationReport.model_validate(result["report"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Upstream verification provider error: {exc}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Verification pipeline failed: {exc}",
        ) from exc


@app.post("/api/verify/text", response_model=VerificationReport)
async def verify_text(
    payload: TextVerifyRequest,
    graph: Any = Depends(get_verification_graph),
) -> VerificationReport:
    try:
        extracted = extract_from_text(payload.text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return await _run_pipeline(graph, extracted)


@app.post("/api/verify/image", response_model=VerificationReport)
async def verify_image(
    file: UploadFile = File(...),
    graph: Any = Depends(get_verification_graph),
    image_extractor: ImageExtractorFn = Depends(get_image_extractor),
) -> VerificationReport:
    content_type = (file.content_type or "").lower()
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported image type '{content_type}'. Allowed: PNG, JPEG, WebP.",
        )

    image_bytes = await file.read()
    if not image_bytes:
        raise HTTPException(status_code=400, detail="Uploaded image file is empty.")
    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="Image exceeds maximum allowed size of 10 MB.")

    try:
        extracted = await image_extractor(image_bytes, content_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Screenshot text extraction failed: {exc}",
        ) from exc

    return await _run_pipeline(graph, extracted)
