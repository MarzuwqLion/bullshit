from __future__ import annotations

import ast
import json
from pathlib import Path

import pytest
from fastapi.routing import APIRoute
from pydantic import ValidationError

from app.config import Settings
from app.graph.workflow import build_verification_graph, sanitize_inline_urls
from app.main import app
from app.schemas import (
    AtomizedClaimsOutput,
    CitedSource,
    EvidenceItem,
    GroundedExplanation,
    JevClaimEvaluation,
    SourceStance,
    VerdictTier,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
INGESTION_DIR = REPO_ROOT / "backend" / "app" / "ingestion"
GOLDEN_EVALS_PATH = REPO_ROOT / "evals" / "golden_cases.json"


class _StubAtomizer:
    async def atomize_claims(
        self, text: str, max_claims: int, as_of_date: str
    ) -> AtomizedClaimsOutput:
        return AtomizedClaimsOutput(claims=[])


class _StubExplainer:
    async def generate_explanation(
        self,
        claim_text: str,
        tier: VerdictTier,
        truth_score: int,
        sources: list[CitedSource],
        as_of_date: str,
    ) -> GroundedExplanation:
        return GroundedExplanation(reasoning="stub", cited_urls=[])


class _StubScorer:
    async def score_checkability(self, claims: list[str]) -> dict[int, float]:
        return {}

    async def evaluate_claim(
        self, claim_text: str, evidence: list[EvidenceItem], as_of_date: str
    ) -> JevClaimEvaluation:
        return JevClaimEvaluation(evidence_sufficiency=0.0, claim_truth=0.0)


class _StubRetriever:
    async def search(self, query: str) -> list[EvidenceItem]:
        return []


def test_adr001_ingestion_has_no_verification_imports() -> None:
    forbidden_prefixes = (
        "app.graph",
        "app.services.jev_client",
        "app.services.search_client",
    )
    for py_file in INGESTION_DIR.glob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert not alias.name.startswith(forbidden_prefixes), (
                        f"ADR-001 violation in {py_file.name}: forbidden import {alias.name}"
                    )
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert not node.module.startswith(forbidden_prefixes), (
                    f"ADR-001 violation in {py_file.name}: forbidden import from {node.module}"
                )


def test_adr002_graph_topology_is_strictly_linear() -> None:
    compiled = build_verification_graph(
        settings=Settings(),
        atomizer=_StubAtomizer(),
        explainer=_StubExplainer(),
        scorer=_StubScorer(),
        retriever=_StubRetriever(),
    )
    drawable = compiled.get_graph()
    edges = {(edge.source, edge.target) for edge in drawable.edges}
    expected_edges = {
        ("__start__", "atomize_claims"),
        ("atomize_claims", "retrieve_evidence"),
        ("retrieve_evidence", "evaluate_claims"),
        ("evaluate_claims", "synthesize_report"),
        ("synthesize_report", "__end__"),
    }
    assert edges == expected_edges


def test_all_api_routes_declare_explicit_response_models() -> None:
    api_routes = [
        route
        for route in app.routes
        if isinstance(route, APIRoute) and route.path.startswith("/api/")
    ]
    assert api_routes, "Expected at least one /api/ route"
    for route in api_routes:
        assert route.response_model is not None, (
            f"API route {route.path} must declare an explicit response_model"
        )


@pytest.mark.parametrize(
    "bad_url",
    [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "ftp://example.com/file",
        "not-a-url",
    ],
)
def test_url_schema_rejects_unsafe_schemes(bad_url: str) -> None:
    with pytest.raises(ValidationError):
        EvidenceItem(url=bad_url)
    with pytest.raises(ValidationError):
        CitedSource(url=bad_url, stance=SourceStance.CONTEXT)


def test_inline_url_sanitizer_redacts_unverified_links() -> None:
    allowed = {"https://docs.python.org/3/faq/general.html"}
    prose = (
        "Confirmed by https://docs.python.org/3/faq/general.html. "
        "Also see https://hallucinated.example/fake for details."
    )
    cleaned = sanitize_inline_urls(prose, allowed)
    assert "https://docs.python.org/3/faq/general.html." in cleaned
    assert "https://hallucinated.example/fake" not in cleaned
    assert "[unverified-link-removed]" in cleaned


def test_golden_eval_dataset_is_well_formed() -> None:
    data = json.loads(GOLDEN_EVALS_PATH.read_text(encoding="utf-8"))
    assert "cases" in data and len(data["cases"]) >= 20
    seen_ids: set[str] = set()
    for case in data["cases"]:
        assert case["id"] not in seen_ids
        seen_ids.add(case["id"])
        assert case["input_type"] in {"text", "screenshot"}
        assert isinstance(case["input"], str) and case["input"].strip()
        assert case["expected_overall_tier"]

    pairs = data.get("symmetry_pairs", [])
    assert len(pairs) >= 3
    for pair in pairs:
        assert pair["id"] not in seen_ids
        seen_ids.add(pair["id"])
        assert pair["kind"] in {"polarity", "framing_invariance"}
        assert isinstance(pair["input_a"], str) and pair["input_a"].strip()
        assert isinstance(pair["input_b"], str) and pair["input_b"].strip()
