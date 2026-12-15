from __future__ import annotations

import math
from typing import Any

import httpx

from app.config import Settings, get_settings
from app.prompts import (
    JEV_SOURCE_STANCE_CRITERIA,
    build_jev_checkability_instruction,
    build_jev_source_stance_instruction,
    build_jev_sufficiency_instruction,
    build_jev_truth_instruction,
)
from app.schemas import EvidenceItem, JevChoiceResult, JevClaimEvaluation
from app.services.retry import run_with_retries


def apply_temperature_scaling(prob: float, temperature: float = 1.0) -> float:
    """Calibrate a probability in (0, 1) via temperature scaling in logit space."""
    clamped = min(max(prob, 1e-6), 1.0 - 1e-6)
    if temperature <= 0 or math.isclose(temperature, 1.0):
        return round(min(max(prob, 0.0), 1.0), 4)
    logit = math.log(clamped / (1.0 - clamped))
    scaled = 1.0 / (1.0 + math.exp(-(logit / temperature)))
    return round(min(max(scaled, 0.0), 1.0), 4)


class JevClient:
    """Async client for TypeSafe System One (Jev) implementing ProbabilisticScorerPort."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    async def query(self, state: Any, questions: dict[str, dict[str, Any]]) -> dict[str, Any]:
        if not self.settings.typesafe_api_key:
            raise ValueError("TYPESAFE_API_KEY is required to call TypeSafe Jev.")

        url = f"{self.settings.typesafe_api_base_url.rstrip('/')}/systemone"
        payload = {
            "model": self.settings.jev_model,
            "state": state,
            "questions": questions,
        }
        headers = {
            "Authorization": f"Bearer {self.settings.typesafe_api_key}",
            "Content-Type": "application/json",
        }

        async def _post() -> dict[str, Any]:
            async with httpx.AsyncClient(timeout=self.settings.jev_timeout_seconds) as client:
                response = await client.post(url, json=payload, headers=headers)
                response.raise_for_status()
                data = response.json()
                answers = data.get("answers", {})
                return answers if isinstance(answers, dict) else {}

        return await run_with_retries(
            _post,
            max_retries=self.settings.provider_max_retries,
            base_delay=self.settings.provider_retry_base_delay,
        )

    async def score_checkability(self, claims: list[str]) -> dict[int, float]:
        """Batch-score whether each candidate claim is objectively verifiable."""
        if not claims:
            return {}

        state = {
            "candidate_claims": [
                {"index": idx, "statement": claim} for idx, claim in enumerate(claims)
            ]
        }
        questions = {
            f"checkable_{idx}": {
                "type": "noul",
                "instructions": build_jev_checkability_instruction(idx),
            }
            for idx in range(len(claims))
        }

        answers = await self.query(state=state, questions=questions)
        results: dict[int, float] = {}
        for idx in range(len(claims)):
            raw = float(answers.get(f"checkable_{idx}", {}).get("noul", 0.5))
            results[idx] = apply_temperature_scaling(raw, self.settings.jev_temperature)
        return results

    async def evaluate_claim(
        self, claim_text: str, evidence: list[EvidenceItem], as_of_date: str
    ) -> JevClaimEvaluation:
        """Run a single parallel Jev call for sufficiency, truth probability, and source stances."""
        if not evidence:
            return JevClaimEvaluation(
                evidence_sufficiency=0.0,
                claim_truth=0.0,
                raw_evidence_sufficiency=0.0,
                raw_claim_truth=0.0,
                source_stances={},
            )

        state = {
            "as_of_date": as_of_date,
            "claim": claim_text,
            "sources": [
                {
                    "index": idx,
                    "title": item.title,
                    "domain": item.domain,
                    "url": item.url,
                    "published_date": item.published_date,
                    "snippet": item.snippet,
                }
                for idx, item in enumerate(evidence)
            ],
        }

        questions: dict[str, dict[str, Any]] = {
            "evidence_sufficient": {
                "type": "noul",
                "instructions": build_jev_sufficiency_instruction(as_of_date),
            },
            "claim_truth": {
                "type": "noul",
                "instructions": build_jev_truth_instruction(as_of_date),
            },
        }

        for idx in range(len(evidence)):
            questions[f"source_{idx}_stance"] = {
                "type": "choice",
                "instructions": build_jev_source_stance_instruction(idx),
                "criteria": JEV_SOURCE_STANCE_CRITERIA,
            }

        answers = await self.query(state=state, questions=questions)

        raw_sufficiency = round(
            min(max(float(answers.get("evidence_sufficient", {}).get("noul", 0.0)), 0.0), 1.0), 4
        )
        raw_truth = round(
            min(max(float(answers.get("claim_truth", {}).get("noul", 0.0)), 0.0), 1.0), 4
        )

        sufficiency = apply_temperature_scaling(raw_sufficiency, self.settings.jev_temperature)
        truth = apply_temperature_scaling(raw_truth, self.settings.jev_temperature)

        stances: dict[int, JevChoiceResult] = {}
        for idx in range(len(evidence)):
            ans = answers.get(f"source_{idx}_stance", {})
            choice = str(ans.get("choice", "irrelevant")).lower()
            probs = {
                str(k).lower(): float(v)
                for k, v in (ans.get("probabilities") or {}).items()
            }
            confidence = float(ans.get("confidence", probs.get(choice, 0.0)))
            stances[idx] = JevChoiceResult(
                choice=choice,
                probabilities=probs,
                confidence=round(min(max(confidence, 0.0), 1.0), 4),
            )

        return JevClaimEvaluation(
            evidence_sufficiency=sufficiency,
            claim_truth=truth,
            raw_evidence_sufficiency=raw_sufficiency,
            raw_claim_truth=raw_truth,
            source_stances=stances,
        )
