from __future__ import annotations

from typing import cast

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from pydantic import SecretStr

from app.config import Settings, get_settings
from app.prompts import build_atomize_system_prompt, build_explanation_system_prompt
from app.schemas import AtomizedClaimsOutput, CitedSource, GroundedExplanation, VerdictTier
from app.services.retry import run_with_retries


class OpenAIVerificationAdapter:
    """Concrete OpenAI GPT-4o adapter implementing ClaimAtomizerPort & ExplanationGeneratorPort."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        if not self.settings.openai_api_key:
            raise ValueError("OPENAI_API_KEY is required for claim atomization and reasoning.")
        self._llm = ChatOpenAI(
            model=self.settings.openai_model,
            api_key=SecretStr(self.settings.openai_api_key),
            temperature=0,
        )

    async def atomize_claims(
        self, text: str, max_claims: int, as_of_date: str
    ) -> AtomizedClaimsOutput:
        structured = self._llm.with_structured_output(AtomizedClaimsOutput)
        messages = [
            SystemMessage(content=build_atomize_system_prompt(max_claims, as_of_date)),
            HumanMessage(content=text),
        ]

        async def _call() -> AtomizedClaimsOutput:
            result = await structured.ainvoke(messages)
            return cast(AtomizedClaimsOutput, result)

        return await run_with_retries(
            _call,
            max_retries=self.settings.provider_max_retries,
            base_delay=self.settings.provider_retry_base_delay,
        )

    async def generate_explanation(
        self,
        claim_text: str,
        tier: VerdictTier,
        truth_score: int,
        sources: list[CitedSource],
        as_of_date: str,
    ) -> GroundedExplanation:
        evidence_block = "\n".join(
            f"[{i + 1}] ({src.stance.value}) {src.title} - {src.url}\nSnippet: {src.snippet}"
            for i, src in enumerate(sources)
        )
        structured = self._llm.with_structured_output(GroundedExplanation)
        messages = [
            SystemMessage(content=build_explanation_system_prompt(as_of_date)),
            HumanMessage(
                content=(
                    f"Claim: {claim_text}\n"
                    f"Calibrated Verdict: {tier.value} (truth_score={truth_score}/100)\n\n"
                    f"Verified Sources:\n{evidence_block}"
                )
            ),
        ]

        async def _call() -> GroundedExplanation:
            result = await structured.ainvoke(messages)
            return cast(GroundedExplanation, result)

        return await run_with_retries(
            _call,
            max_retries=self.settings.provider_max_retries,
            base_delay=self.settings.provider_retry_base_delay,
        )
