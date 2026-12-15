from __future__ import annotations

from datetime import UTC, date, datetime
from enum import StrEnum
from typing import Literal
from urllib.parse import urlparse
from uuid import uuid4

from pydantic import BaseModel, Field, field_validator


def validate_http_url(value: str) -> str:
    cleaned = value.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"URL must use http or https with a valid host: {value!r}")
    return cleaned


class VerdictTier(StrEnum):
    VERIFIED = "VERIFIED"
    MOSTLY_TRUE = "MOSTLY_TRUE"
    MIXED = "MIXED"
    MISLEADING = "MISLEADING"
    FALSE = "FALSE"
    UNVERIFIED = "UNVERIFIED"


class SourceStance(StrEnum):
    SUPPORTS = "supports"
    REFUTES = "refutes"
    CONTEXT = "context"


class ExtractedInput(BaseModel):
    input_type: Literal["text", "screenshot"]
    extracted_text: str = Field(..., min_length=1)
    raw_char_count: int = Field(..., ge=0)


class EvidenceItem(BaseModel):
    url: str = Field(..., min_length=1)
    title: str = ""
    domain: str = ""
    snippet: str = ""
    score: float = Field(default=0.0, ge=0.0)
    published_date: str | None = None

    @field_validator("url")
    @classmethod
    def _validate_url(cls, value: str) -> str:
        return validate_http_url(value)


class CitedSource(BaseModel):
    url: str = Field(..., min_length=1)
    title: str = ""
    domain: str = ""
    snippet: str = ""
    stance: SourceStance
    stance_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    published_date: str | None = None

    @field_validator("url")
    @classmethod
    def _validate_url(cls, value: str) -> str:
        return validate_http_url(value)


class ClaimVerdict(BaseModel):
    claim_id: str = Field(..., min_length=1)
    text: str = Field(..., min_length=1)
    truth_score: int = Field(..., ge=0, le=100)
    truth_probability: float = Field(..., ge=0.0, le=1.0)
    evidence_sufficiency: float = Field(..., ge=0.0, le=1.0)
    tier: VerdictTier
    reasoning: str = Field(..., min_length=1)
    sources: list[CitedSource] = Field(default_factory=list)


class PipelineMetadata(BaseModel):
    pipeline_version: str = Field(..., min_length=1)
    prompt_version: str = Field(..., min_length=1)
    llm_model: str = Field(..., min_length=1)
    vision_model: str = Field(..., min_length=1)
    jev_model: str = Field(..., min_length=1)
    jev_temperature: float = Field(..., gt=0.0)


class VerificationReport(BaseModel):
    report_id: str = Field(default_factory=lambda: str(uuid4()))
    input_type: Literal["text", "screenshot"]
    extracted_text: str
    as_of_date: date = Field(default_factory=lambda: datetime.now(UTC).date())
    overall_score: int = Field(..., ge=0, le=100)
    overall_tier: VerdictTier
    summary: str = Field(..., min_length=1)
    claims: list[ClaimVerdict] = Field(default_factory=list)
    pipeline_metadata: PipelineMetadata
    processed_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class TextVerifyRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=15000)


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    configured_providers: dict[str, bool]


class AtomizedClaimsOutput(BaseModel):
    claims: list[str] = Field(
        default_factory=list,
        description=(
            "List of atomic, self-contained factual claims extracted from the text. "
            "Each claim must stand alone without unresolved pronouns."
        ),
    )


class GroundedExplanation(BaseModel):
    reasoning: str = Field(
        ...,
        min_length=1,
        description=(
            "Ultra-concise 1-2 sentence verdict rationale (under 35 words) grounded in the "
            "provided sources without repeating source context verbatim."
        ),
    )
    cited_urls: list[str] = Field(
        default_factory=list,
        description="Exact URLs from the provided evidence list that were used in reasoning.",
    )


class JevChoiceResult(BaseModel):
    choice: str
    probabilities: dict[str, float] = Field(default_factory=dict)
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)


class JevClaimEvaluation(BaseModel):
    evidence_sufficiency: float = Field(..., ge=0.0, le=1.0)
    claim_truth: float = Field(..., ge=0.0, le=1.0)
    raw_evidence_sufficiency: float = Field(default=0.0, ge=0.0, le=1.0)
    raw_claim_truth: float = Field(default=0.0, ge=0.0, le=1.0)
    source_stances: dict[int, JevChoiceResult] = Field(default_factory=dict)
