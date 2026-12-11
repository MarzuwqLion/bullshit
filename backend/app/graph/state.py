from __future__ import annotations

from datetime import date
from typing import Literal, TypedDict

from app.schemas import ClaimVerdict, EvidenceItem, VerificationReport


class AtomicClaim(TypedDict):
    claim_id: str
    text: str


class VerificationState(TypedDict, total=False):
    input_type: Literal["text", "screenshot"]
    extracted_text: str
    as_of_date: date
    atomic_claims: list[AtomicClaim]
    evidence_by_claim: dict[str, list[EvidenceItem]]
    claim_verdicts: list[ClaimVerdict]
    report: VerificationReport
    executed_nodes: list[str]
