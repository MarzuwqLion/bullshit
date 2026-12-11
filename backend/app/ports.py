from __future__ import annotations

from typing import Protocol, runtime_checkable

from app.schemas import (
    AtomizedClaimsOutput,
    CitedSource,
    EvidenceItem,
    GroundedExplanation,
    JevClaimEvaluation,
    VerdictTier,
)


@runtime_checkable
class VisionTranscriberPort(Protocol):
    async def transcribe_image(self, data_uri: str) -> str: ...


@runtime_checkable
class ClaimAtomizerPort(Protocol):
    async def atomize_claims(
        self, text: str, max_claims: int, as_of_date: str
    ) -> AtomizedClaimsOutput: ...


@runtime_checkable
class ExplanationGeneratorPort(Protocol):
    async def generate_explanation(
        self,
        claim_text: str,
        tier: VerdictTier,
        truth_score: int,
        sources: list[CitedSource],
        as_of_date: str,
    ) -> GroundedExplanation: ...


@runtime_checkable
class EvidenceRetrieverPort(Protocol):
    async def search(self, query: str) -> list[EvidenceItem]: ...


@runtime_checkable
class ProbabilisticScorerPort(Protocol):
    async def score_checkability(self, claims: list[str]) -> dict[int, float]: ...

    async def evaluate_claim(
        self, claim_text: str, evidence: list[EvidenceItem], as_of_date: str
    ) -> JevClaimEvaluation: ...


@runtime_checkable
class TelemetrySinkPort(Protocol):
    def record_claim_event(self, event: dict[str, object]) -> None: ...
