from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.graph.workflow import build_verification_graph
from app.ingestion.extractor import extract_from_image, extract_from_text
from app.main import app, get_image_extractor, get_verification_graph
from app.prompts import PROMPT_VERSION
from app.schemas import (
    AtomizedClaimsOutput,
    CitedSource,
    EvidenceItem,
    ExtractedInput,
    GroundedExplanation,
    JevChoiceResult,
    JevClaimEvaluation,
    VerdictTier,
    VerificationReport,
)
from app.services.jev_client import JevClient, apply_temperature_scaling


class FakeVisionTranscriber:
    def __init__(self, text: str) -> None:
        self._text = text

    async def transcribe_image(self, data_uri: str) -> str:
        assert data_uri.startswith("data:image/")
        return self._text


class FakeAtomizer:
    def __init__(self, claims: list[str]) -> None:
        self._claims = claims

    async def atomize_claims(
        self, text: str, max_claims: int, as_of_date: str
    ) -> AtomizedClaimsOutput:
        return AtomizedClaimsOutput(claims=self._claims[:max_claims])


class FakeExplainer:
    def __init__(self, fn: Any) -> None:
        self._fn = fn

    async def generate_explanation(
        self,
        claim_text: str,
        tier: VerdictTier,
        truth_score: int,
        sources: list[CitedSource],
        as_of_date: str,
    ) -> GroundedExplanation:
        return self._fn(claim_text, tier, truth_score, sources, as_of_date)


class FakeJevScorer:
    def __init__(
        self,
        checkability: dict[int, float],
        evaluations: dict[str, JevClaimEvaluation | Exception],
    ) -> None:
        self._checkability = checkability
        self._evaluations = evaluations

    async def score_checkability(self, claims: list[str]) -> dict[int, float]:
        return {idx: self._checkability.get(idx, 0.9) for idx in range(len(claims))}

    async def evaluate_claim(
        self, claim_text: str, evidence: list[EvidenceItem], as_of_date: str
    ) -> JevClaimEvaluation:
        outcome = self._evaluations[claim_text]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


class FakeRetriever:
    def __init__(self, results_by_claim: dict[str, list[EvidenceItem] | Exception]) -> None:
        self._results_by_claim = results_by_claim

    async def search(self, query: str) -> list[EvidenceItem]:
        outcome = self._results_by_claim.get(query, [])
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


class MemoryTelemetrySink:
    def __init__(self) -> None:
        self.events: list[dict[str, object]] = []

    def record_claim_event(self, event: dict[str, object]) -> None:
        self.events.append(event)


@pytest.mark.asyncio
async def test_decoupled_text_and_vision_ingestion() -> None:
    text_input = extract_from_text("  Water boils at 100C at sea level.\r\n\r\n\r\n  ")
    assert text_input.input_type == "text"
    assert text_input.extracted_text == "Water boils at 100C at sea level."

    img_input = await extract_from_image(
        b"\x89PNG\r\n\x1a\nfakebytes",
        "image/png",
        settings=Settings(),
        transcriber=FakeVisionTranscriber("  Breaking: Eiffel Tower is in Paris.  "),
    )
    assert img_input.input_type == "screenshot"
    assert img_input.extracted_text == "Breaking: Eiffel Tower is in Paris."


@pytest.mark.asyncio
async def test_deterministic_order_url_grounding_inline_sanitization_and_telemetry() -> None:
    claim_fact = "The Eiffel Tower is located in Paris."
    claim_opinion = "Paris is the best city in the world."

    valid_url = "https://www.toureiffel.paris/en/the-monument"
    hallucinated_url = "https://fake-source.example/made-up-fact"

    telemetry = MemoryTelemetrySink()
    graph = build_verification_graph(
        settings=Settings(),
        atomizer=FakeAtomizer([claim_fact, claim_opinion]),
        explainer=FakeExplainer(
            lambda *_args: GroundedExplanation(
                reasoning=(
                    f"Confirmed by {valid_url}. Ignore hallucinated {hallucinated_url}."
                ),
                cited_urls=[hallucinated_url, valid_url],
            )
        ),
        scorer=FakeJevScorer(
            checkability={0: 0.95, 1: 0.12},
            evaluations={
                claim_fact: JevClaimEvaluation(
                    evidence_sufficiency=0.92,
                    claim_truth=0.96,
                    raw_evidence_sufficiency=0.92,
                    raw_claim_truth=0.96,
                    source_stances={
                        0: JevChoiceResult(
                            choice="supports",
                            probabilities={"supports": 0.95},
                            confidence=0.95,
                        )
                    },
                )
            },
        ),
        retriever=FakeRetriever(
            results_by_claim={
                claim_fact: [
                    EvidenceItem(
                        url=valid_url,
                        title="The Eiffel Tower - Official Site",
                        domain="toureiffel.paris",
                        snippet="Located on the Champ de Mars in Paris, France.",
                        score=0.98,
                    )
                ]
            }
        ),
        telemetry=telemetry,
    )
    result = await graph.ainvoke(
        {
            "input_type": "text",
            "extracted_text": f"{claim_fact} {claim_opinion}",
            "executed_nodes": [],
        }
    )

    assert result["executed_nodes"] == [
        "atomize_claims",
        "retrieve_evidence",
        "evaluate_claims",
        "synthesize_report",
    ]

    report: VerificationReport = result["report"]
    assert report.pipeline_metadata.prompt_version == PROMPT_VERSION
    assert len(report.claims) == 1
    verdict = report.claims[0]
    assert verdict.claim_id == "claim_1"
    assert verdict.tier == VerdictTier.VERIFIED
    assert verdict.truth_score == 96
    assert [s.url for s in verdict.sources] == [valid_url]
    assert hallucinated_url not in verdict.reasoning
    assert valid_url in verdict.reasoning
    assert len(telemetry.events) == 1
    assert telemetry.events[0]["raw_claim_truth"] == 0.96


@pytest.mark.asyncio
async def test_jev_evidence_sufficiency_gate_prevents_overconfident_speculation() -> None:
    claim_unverified = "A secret base was built on Mars in 1998."
    claim_no_results = "Unicorns were officially discovered in 2026."

    graph = build_verification_graph(
        settings=Settings(unverified_max_score=25, evidence_sufficiency_threshold=0.5),
        atomizer=FakeAtomizer([claim_unverified, claim_no_results]),
        explainer=FakeExplainer(
            lambda *_args: pytest.fail("Explainer should not run when gated UNVERIFIED")
        ),
        scorer=FakeJevScorer(
            checkability={0: 0.9, 1: 0.9},
            evaluations={
                claim_unverified: JevClaimEvaluation(
                    evidence_sufficiency=0.20,
                    claim_truth=0.91,
                    raw_evidence_sufficiency=0.20,
                    raw_claim_truth=0.91,
                    source_stances={
                        0: JevChoiceResult(
                            choice="context",
                            probabilities={"context": 0.8},
                            confidence=0.8,
                        )
                    },
                ),
                claim_no_results: JevClaimEvaluation(
                    evidence_sufficiency=0.0,
                    claim_truth=0.0,
                ),
            },
        ),
        retriever=FakeRetriever(
            results_by_claim={
                claim_unverified: [
                    EvidenceItem(
                        url="https://nasa.gov/mars",
                        title="Mars Overview",
                        domain="nasa.gov",
                        snippet="General overview of Mars exploration.",
                        score=0.4,
                    )
                ],
                claim_no_results: [],
            }
        ),
    )
    result = await graph.ainvoke(
        {
            "input_type": "text",
            "extracted_text": f"{claim_unverified} {claim_no_results}",
            "executed_nodes": [],
        }
    )

    report: VerificationReport = result["report"]
    assert report.overall_tier == VerdictTier.UNVERIFIED
    assert report.overall_score <= 25
    assert all(c.tier == VerdictTier.UNVERIFIED for c in report.claims)
    assert all(c.truth_score <= 25 for c in report.claims)


@pytest.mark.asyncio
async def test_per_claim_fault_isolation_degrades_only_failed_claim() -> None:
    good_claim = "Python was first released in 1991."
    failing_retrieval_claim = "Claim whose search call fails."
    failing_scorer_claim = "Claim whose Jev call fails."
    valid_url = "https://docs.python.org/3/faq/general.html"

    telemetry = MemoryTelemetrySink()
    graph = build_verification_graph(
        settings=Settings(),
        atomizer=FakeAtomizer([good_claim, failing_retrieval_claim, failing_scorer_claim]),
        explainer=FakeExplainer(
            lambda *_args: GroundedExplanation(
                reasoning=f"Confirmed by {valid_url}.",
                cited_urls=[valid_url],
            )
        ),
        scorer=FakeJevScorer(
            checkability={0: 0.95, 1: 0.95, 2: 0.95},
            evaluations={
                good_claim: JevClaimEvaluation(
                    evidence_sufficiency=0.95,
                    claim_truth=0.98,
                    raw_evidence_sufficiency=0.95,
                    raw_claim_truth=0.98,
                    source_stances={
                        0: JevChoiceResult(
                            choice="supports",
                            probabilities={"supports": 0.99},
                            confidence=0.99,
                        )
                    },
                ),
                failing_scorer_claim: RuntimeError("Jev upstream 503"),
            },
        ),
        retriever=FakeRetriever(
            results_by_claim={
                good_claim: [
                    EvidenceItem(
                        url=valid_url,
                        title="Python FAQ",
                        domain="docs.python.org",
                        snippet="Python was released in 1991.",
                        score=0.99,
                    )
                ],
                failing_retrieval_claim: RuntimeError("Tavily timeout"),
                failing_scorer_claim: [
                    EvidenceItem(
                        url="https://example.org/evidence",
                        title="Example",
                        domain="example.org",
                        snippet="Some snippet.",
                        score=0.7,
                    )
                ],
            }
        ),
        telemetry=telemetry,
    )

    result = await graph.ainvoke(
        {
            "input_type": "text",
            "extracted_text": "multi-claim post",
            "executed_nodes": [],
        }
    )
    report: VerificationReport = result["report"]
    assert len(report.claims) == 3
    assert report.claims[0].tier == VerdictTier.VERIFIED
    assert report.claims[1].tier == VerdictTier.UNVERIFIED
    assert report.claims[1].truth_score == 0
    assert report.claims[2].tier == VerdictTier.UNVERIFIED
    assert report.claims[2].truth_score == 0
    event_types = {e["event"] for e in telemetry.events}
    assert {"retrieval_error", "scoring_error", "claim_evaluated"}.issubset(event_types)


def test_temperature_scaling_identity_and_softening() -> None:
    assert apply_temperature_scaling(0.8, 1.0) == 0.8
    softened = apply_temperature_scaling(0.9, 2.0)
    assert 0.5 < softened < 0.9


def test_fastapi_endpoints_return_valid_schema() -> None:
    claim = "Python was first released in 1991."
    valid_url = "https://docs.python.org/3/faq/general.html"

    graph = build_verification_graph(
        settings=Settings(),
        atomizer=FakeAtomizer([claim]),
        explainer=FakeExplainer(
            lambda *_args: GroundedExplanation(
                reasoning=f"Official Python docs ({valid_url}) confirm 1991 release.",
                cited_urls=[valid_url],
            )
        ),
        scorer=FakeJevScorer(
            checkability={0: 0.95},
            evaluations={
                claim: JevClaimEvaluation(
                    evidence_sufficiency=0.95,
                    claim_truth=0.98,
                    raw_evidence_sufficiency=0.95,
                    raw_claim_truth=0.98,
                    source_stances={
                        0: JevChoiceResult(
                            choice="supports",
                            probabilities={"supports": 0.99},
                            confidence=0.99,
                        )
                    },
                )
            },
        ),
        retriever=FakeRetriever(
            results_by_claim={
                claim: [
                    EvidenceItem(
                        url=valid_url,
                        title="General Python FAQ",
                        domain="docs.python.org",
                        snippet="Python was created by Guido van Rossum and released in 1991.",
                        score=0.99,
                    )
                ]
            }
        ),
    )

    async def fake_image_extractor(_bytes: bytes, _mime: str) -> ExtractedInput:
        return ExtractedInput(
            input_type="screenshot",
            extracted_text=claim,
            raw_char_count=len(claim),
        )

    app.dependency_overrides[get_verification_graph] = lambda: graph
    app.dependency_overrides[get_image_extractor] = lambda: fake_image_extractor

    try:
        client = TestClient(app)

        health_res = client.get("/api/health")
        assert health_res.status_code == 200
        assert health_res.json()["status"] == "ok"

        text_res = client.post("/api/verify/text", json={"text": claim})
        assert text_res.status_code == 200
        text_report = VerificationReport.model_validate(text_res.json())
        assert text_report.overall_tier == VerdictTier.VERIFIED
        assert text_report.claims[0].sources[0].url == valid_url
        assert text_report.pipeline_metadata.prompt_version == PROMPT_VERSION

        img_res = client.post(
            "/api/verify/image",
            files={"file": ("shot.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
        )
        assert img_res.status_code == 200
        img_report = VerificationReport.model_validate(img_res.json())
        assert img_report.input_type == "screenshot"
        assert img_report.overall_tier == VerdictTier.VERIFIED

        bad_type_res = client.post(
            "/api/verify/image",
            files={"file": ("doc.txt", b"hello", "text/plain")},
        )
        assert bad_type_res.status_code == 400
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_jev_client_uses_systemone_endpoint_and_choice_criteria(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    class _MockResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return {
                "model": "jev-latest",
                "answers": {
                    "evidence_sufficient": {"type": "noul", "noul": 0.9},
                    "claim_truth": {"type": "noul", "noul": 0.85},
                    "source_0_stance": {
                        "type": "choice",
                        "choice": "supports",
                        "confidence": 0.95,
                        "probabilities": {"supports": 0.95, "refutes": 0.05},
                    },
                },
            }

    class _MockAsyncClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> _MockAsyncClient:
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        async def post(
            self, url: str, json: dict[str, Any], headers: dict[str, str]
        ) -> _MockResponse:
            captured["url"] = url
            captured["json"] = json
            captured["headers"] = headers
            return _MockResponse()

    monkeypatch.setattr("app.services.jev_client.httpx.AsyncClient", _MockAsyncClient)

    client = JevClient(
        Settings(typesafe_api_key="test-key", typesafe_api_base_url="https://api.typesafe.ai/v1")
    )
    ev = [
        EvidenceItem(
            url="https://example.org/a",
            title="Example",
            domain="example.org",
            snippet="Confirms claim.",
        )
    ]
    res = await client.evaluate_claim("Water is H2O.", ev, "2026-12-14")

    assert captured["url"] == "https://api.typesafe.ai/v1/systemone"
    stance_q = captured["json"]["questions"]["source_0_stance"]
    assert stance_q["type"] == "choice"
    assert "criteria" in stance_q and "options" not in stance_q
    assert set(stance_q["criteria"].keys()) == {"supports", "refutes", "context", "irrelevant"}
    assert res.claim_truth == 0.85
    assert res.source_stances[0].choice == "supports"
