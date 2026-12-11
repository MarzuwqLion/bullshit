from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import UTC, date, datetime
from typing import Any

from langgraph.graph import END, START, StateGraph

from app.config import Settings, get_settings
from app.graph.state import AtomicClaim, VerificationState
from app.ports import (
    ClaimAtomizerPort,
    EvidenceRetrieverPort,
    ExplanationGeneratorPort,
    ProbabilisticScorerPort,
    TelemetrySinkPort,
)
from app.prompts import PROMPT_VERSION
from app.schemas import (
    CitedSource,
    ClaimVerdict,
    EvidenceItem,
    PipelineMetadata,
    SourceStance,
    VerdictTier,
    VerificationReport,
)
from app.services.jev_client import JevClient
from app.services.openai_adapter import OpenAIVerificationAdapter
from app.services.search_client import TavilySearchService
from app.services.telemetry import JsonlTelemetrySink, NullTelemetrySink

logger = logging.getLogger(__name__)

URL_PATTERN = re.compile(r"https?://[^\s\)\]\}>\"',;]+", re.IGNORECASE)


def sanitize_inline_urls(text: str, allowed_urls: set[str]) -> str:
    """Remove or redact any inline URL in reasoning prose that was not retrieved by Tavily."""

    def _replace(match: re.Match[str]) -> str:
        raw_url = match.group(0)
        trimmed = raw_url.rstrip(".")
        trailing = raw_url[len(trimmed) :]
        if trimmed in allowed_urls:
            return raw_url
        return f"[unverified-link-removed]{trailing}"

    return URL_PATTERN.sub(_replace, text)


def score_to_tier(score: int) -> VerdictTier:
    if score >= 80:
        return VerdictTier.VERIFIED
    if score >= 60:
        return VerdictTier.MOSTLY_TRUE
    if score >= 40:
        return VerdictTier.MIXED
    if score >= 20:
        return VerdictTier.MISLEADING
    return VerdictTier.FALSE


def _default_telemetry(settings: Settings) -> TelemetrySinkPort:
    if settings.telemetry_log_path:
        return JsonlTelemetrySink(settings.telemetry_log_path)
    return NullTelemetrySink()


def build_verification_graph(
    settings: Settings | None = None,
    atomizer: ClaimAtomizerPort | None = None,
    explainer: ExplanationGeneratorPort | None = None,
    scorer: ProbabilisticScorerPort | None = None,
    retriever: EvidenceRetrieverPort | None = None,
    telemetry: TelemetrySinkPort | None = None,
) -> Any:
    """Build the deterministic 4-node LangGraph fact-checking workflow."""
    cfg = settings or get_settings()

    shared_openai: OpenAIVerificationAdapter | None = None
    if atomizer is None or explainer is None:
        shared_openai = OpenAIVerificationAdapter(cfg)

    claim_atomizer: ClaimAtomizerPort = atomizer or shared_openai  # type: ignore[assignment]
    explanation_gen: ExplanationGeneratorPort = explainer or shared_openai  # type: ignore[assignment]
    prob_scorer: ProbabilisticScorerPort = scorer or JevClient(cfg)
    evidence_retriever: EvidenceRetrieverPort = retriever or TavilySearchService(cfg)
    telemetry_sink: TelemetrySinkPort = telemetry or _default_telemetry(cfg)

    def _resolve_as_of_date(state: VerificationState) -> date:
        existing = state.get("as_of_date")
        if existing is not None:
            return existing
        return datetime.now(UTC).date()

    async def atomize_claims(state: VerificationState) -> VerificationState:
        extracted_text = state["extracted_text"]
        as_of = _resolve_as_of_date(state)
        executed = list(state.get("executed_nodes", []))
        executed.append("atomize_claims")

        result = await claim_atomizer.atomize_claims(
            text=extracted_text,
            max_claims=cfg.max_claims,
            as_of_date=as_of.isoformat(),
        )
        candidates = [c.strip() for c in result.claims if c.strip()][: cfg.max_claims]

        filtered_candidates: list[str] = []
        if candidates:
            checkability = await prob_scorer.score_checkability(candidates)
            for idx, claim_text in enumerate(candidates):
                if checkability.get(idx, 0.0) >= cfg.checkability_threshold:
                    filtered_candidates.append(claim_text)

        atomic_claims: list[AtomicClaim] = [
            {"claim_id": f"claim_{idx + 1}", "text": text}
            for idx, text in enumerate(filtered_candidates)
        ]
        return {
            "as_of_date": as_of,
            "atomic_claims": atomic_claims,
            "executed_nodes": executed,
        }

    async def retrieve_evidence(state: VerificationState) -> VerificationState:
        executed = list(state.get("executed_nodes", []))
        executed.append("retrieve_evidence")

        claims = state.get("atomic_claims", [])
        if not claims:
            return {"evidence_by_claim": {}, "executed_nodes": executed}

        async def _fetch_isolated(claim: AtomicClaim) -> tuple[str, list[EvidenceItem]]:
            try:
                items = await evidence_retriever.search(claim["text"])
                return claim["claim_id"], items
            except Exception as exc:
                logger.warning("Evidence retrieval failed for %s: %s", claim["claim_id"], exc)
                telemetry_sink.record_claim_event(
                    {
                        "event": "retrieval_error",
                        "claim_id": claim["claim_id"],
                        "error_type": type(exc).__name__,
                        "pipeline_version": cfg.pipeline_version,
                        "prompt_version": PROMPT_VERSION,
                    }
                )
                return claim["claim_id"], []

        pairs = await asyncio.gather(*(_fetch_isolated(claim) for claim in claims))
        return {"evidence_by_claim": dict(pairs), "executed_nodes": executed}

    async def _evaluate_single_claim(
        claim: AtomicClaim, evidence: list[EvidenceItem], as_of: date
    ) -> ClaimVerdict:
        claim_id = claim["claim_id"]
        claim_text = claim["text"]
        started = time.perf_counter()

        if not evidence:
            verdict = ClaimVerdict(
                claim_id=claim_id,
                text=claim_text,
                truth_score=0,
                truth_probability=0.0,
                evidence_sufficiency=0.0,
                tier=VerdictTier.UNVERIFIED,
                reasoning=(
                    "No verifiable sources were retrieved for this claim. "
                    "Assigned UNVERIFIED with a low score rather than speculating."
                ),
                sources=[],
            )
            telemetry_sink.record_claim_event(
                {
                    "event": "claim_evaluated",
                    "claim_id": claim_id,
                    "tier": verdict.tier.value,
                    "truth_score": verdict.truth_score,
                    "evidence_count": 0,
                    "latency_ms": round((time.perf_counter() - started) * 1000, 2),
                    "pipeline_version": cfg.pipeline_version,
                    "prompt_version": PROMPT_VERSION,
                }
            )
            return verdict

        try:
            jev_eval = await prob_scorer.evaluate_claim(claim_text, evidence, as_of.isoformat())
        except Exception as exc:
            logger.warning("Probabilistic scoring failed for %s: %s", claim_id, exc)
            telemetry_sink.record_claim_event(
                {
                    "event": "scoring_error",
                    "claim_id": claim_id,
                    "error_type": type(exc).__name__,
                    "pipeline_version": cfg.pipeline_version,
                    "prompt_version": PROMPT_VERSION,
                }
            )
            return ClaimVerdict(
                claim_id=claim_id,
                text=claim_text,
                truth_score=0,
                truth_probability=0.0,
                evidence_sufficiency=0.0,
                tier=VerdictTier.UNVERIFIED,
                reasoning=(
                    "Probabilistic evaluation failed due to an upstream provider error. "
                    "Assigned UNVERIFIED with a low score rather than speculating."
                ),
                sources=[],
            )

        surviving_sources: list[CitedSource] = []
        for idx, item in enumerate(evidence):
            stance_res = jev_eval.source_stances.get(idx)
            raw_choice = stance_res.choice if stance_res else "irrelevant"
            if raw_choice == "irrelevant":
                continue
            try:
                stance = SourceStance(raw_choice)
            except ValueError:
                stance = SourceStance.CONTEXT
            surviving_sources.append(
                CitedSource(
                    url=item.url,
                    title=item.title,
                    domain=item.domain,
                    snippet=item.snippet,
                    stance=stance,
                    stance_confidence=stance_res.confidence if stance_res else 0.0,
                    published_date=item.published_date,
                )
            )

        # Deterministic anti-speculation gate (ADR-003): Jev can stay confident without evidence,
        # so require both relevant surviving sources and sufficient evidence score.
        insufficient = (
            not surviving_sources
            or jev_eval.evidence_sufficiency < cfg.evidence_sufficiency_threshold
        )
        if insufficient:
            capped_score = min(
                round(jev_eval.claim_truth * 100),
                cfg.unverified_max_score,
            )
            capped_prob = round(capped_score / 100.0, 4)
            verdict = ClaimVerdict(
                claim_id=claim_id,
                text=claim_text,
                truth_score=capped_score,
                truth_probability=capped_prob,
                evidence_sufficiency=jev_eval.evidence_sufficiency,
                tier=VerdictTier.UNVERIFIED,
                reasoning=(
                    "Retrieved sources did not provide sufficient direct evidence to verify "
                    "this claim (evidence sufficiency below threshold). Assigned UNVERIFIED "
                    "with a capped low score rather than speculating."
                ),
                sources=surviving_sources,
            )
            telemetry_sink.record_claim_event(
                {
                    "event": "claim_evaluated",
                    "claim_id": claim_id,
                    "tier": verdict.tier.value,
                    "truth_score": verdict.truth_score,
                    "raw_claim_truth": jev_eval.raw_claim_truth,
                    "scaled_claim_truth": jev_eval.claim_truth,
                    "raw_evidence_sufficiency": jev_eval.raw_evidence_sufficiency,
                    "scaled_evidence_sufficiency": jev_eval.evidence_sufficiency,
                    "gated_unverified": True,
                    "source_domains": [s.domain for s in surviving_sources],
                    "latency_ms": round((time.perf_counter() - started) * 1000, 2),
                    "pipeline_version": cfg.pipeline_version,
                    "prompt_version": PROMPT_VERSION,
                }
            )
            return verdict

        truth_prob = round(min(max(jev_eval.claim_truth, 0.0), 1.0), 4)
        truth_score = round(truth_prob * 100)
        tier = score_to_tier(truth_score)
        allowed_by_url = {src.url: src for src in surviving_sources}

        try:
            explanation = await explanation_gen.generate_explanation(
                claim_text=claim_text,
                tier=tier,
                truth_score=truth_score,
                sources=surviving_sources,
                as_of_date=as_of.isoformat(),
            )
            grounded_urls = [url for url in explanation.cited_urls if url in allowed_by_url]
            safe_reasoning = sanitize_inline_urls(
                explanation.reasoning.strip(), set(allowed_by_url.keys())
            )
        except Exception as exc:
            logger.warning("Explanation generation failed for %s: %s", claim_id, exc)
            grounded_urls = []
            safe_reasoning = (
                f"Calibrated evidence scoring rated this claim {tier.value} "
                f"({truth_score}/100) based on {len(surviving_sources)} retrieved source(s)."
            )

        if grounded_urls:
            ordered_sources = [allowed_by_url[u] for u in dict.fromkeys(grounded_urls)]
            for src in surviving_sources:
                if src.url not in grounded_urls:
                    ordered_sources.append(src)
            final_sources = ordered_sources
        else:
            final_sources = surviving_sources

        verdict = ClaimVerdict(
            claim_id=claim_id,
            text=claim_text,
            truth_score=truth_score,
            truth_probability=truth_prob,
            evidence_sufficiency=jev_eval.evidence_sufficiency,
            tier=tier,
            reasoning=safe_reasoning,
            sources=final_sources,
        )
        telemetry_sink.record_claim_event(
            {
                "event": "claim_evaluated",
                "claim_id": claim_id,
                "tier": verdict.tier.value,
                "truth_score": verdict.truth_score,
                "raw_claim_truth": jev_eval.raw_claim_truth,
                "scaled_claim_truth": jev_eval.claim_truth,
                "raw_evidence_sufficiency": jev_eval.raw_evidence_sufficiency,
                "scaled_evidence_sufficiency": jev_eval.evidence_sufficiency,
                "gated_unverified": False,
                "source_domains": [s.domain for s in final_sources],
                "latency_ms": round((time.perf_counter() - started) * 1000, 2),
                "pipeline_version": cfg.pipeline_version,
                "prompt_version": PROMPT_VERSION,
            }
        )
        return verdict

    async def evaluate_claims(state: VerificationState) -> VerificationState:
        executed = list(state.get("executed_nodes", []))
        executed.append("evaluate_claims")

        claims = state.get("atomic_claims", [])
        evidence_by_claim = state.get("evidence_by_claim", {})
        as_of = _resolve_as_of_date(state)
        if not claims:
            return {"claim_verdicts": [], "executed_nodes": executed}

        verdicts = await asyncio.gather(
            *(
                _evaluate_single_claim(
                    claim, evidence_by_claim.get(claim["claim_id"], []), as_of
                )
                for claim in claims
            )
        )
        return {"claim_verdicts": list(verdicts), "executed_nodes": executed}

    async def synthesize_report(state: VerificationState) -> VerificationState:
        executed = list(state.get("executed_nodes", []))
        executed.append("synthesize_report")

        as_of = _resolve_as_of_date(state)
        metadata = PipelineMetadata(
            pipeline_version=cfg.pipeline_version,
            prompt_version=PROMPT_VERSION,
            llm_model=cfg.openai_model,
            vision_model=cfg.openai_vision_model,
            jev_model=cfg.jev_model,
            jev_temperature=cfg.jev_temperature,
        )

        verdicts = state.get("claim_verdicts", [])
        if not verdicts:
            report = VerificationReport(
                input_type=state["input_type"],
                extracted_text=state["extracted_text"],
                as_of_date=as_of,
                overall_score=0,
                overall_tier=VerdictTier.UNVERIFIED,
                summary=(
                    "No objectively verifiable factual claims were identified "
                    "in the submitted content."
                ),
                claims=[],
                pipeline_metadata=metadata,
            )
            return {"report": report, "executed_nodes": executed}

        overall_score = round(sum(v.truth_score for v in verdicts) / len(verdicts))
        all_unverified = all(v.tier == VerdictTier.UNVERIFIED for v in verdicts)

        if all_unverified:
            overall_score = min(overall_score, cfg.unverified_max_score)
            overall_tier = VerdictTier.UNVERIFIED
        else:
            overall_tier = score_to_tier(overall_score)

        verified_count = sum(
            1 for v in verdicts if v.tier in (VerdictTier.VERIFIED, VerdictTier.MOSTLY_TRUE)
        )
        false_count = sum(
            1 for v in verdicts if v.tier in (VerdictTier.FALSE, VerdictTier.MISLEADING)
        )
        unverified_count = sum(1 for v in verdicts if v.tier == VerdictTier.UNVERIFIED)

        summary = (
            f"Evaluated {len(verdicts)} factual claim(s): "
            f"{verified_count} supported/mostly true, "
            f"{false_count} false/misleading, "
            f"{unverified_count} unverified. "
            f"Overall rating: {overall_tier.value} ({overall_score}/100)."
        )

        report = VerificationReport(
            input_type=state["input_type"],
            extracted_text=state["extracted_text"],
            as_of_date=as_of,
            overall_score=overall_score,
            overall_tier=overall_tier,
            summary=summary,
            claims=verdicts,
            pipeline_metadata=metadata,
        )
        return {"report": report, "executed_nodes": executed}

    graph = StateGraph(VerificationState)
    graph.add_node("atomize_claims", atomize_claims)
    graph.add_node("retrieve_evidence", retrieve_evidence)
    graph.add_node("evaluate_claims", evaluate_claims)
    graph.add_node("synthesize_report", synthesize_report)

    graph.add_edge(START, "atomize_claims")
    graph.add_edge("atomize_claims", "retrieve_evidence")
    graph.add_edge("retrieve_evidence", "evaluate_claims")
    graph.add_edge("evaluate_claims", "synthesize_report")
    graph.add_edge("synthesize_report", END)

    return graph.compile()
