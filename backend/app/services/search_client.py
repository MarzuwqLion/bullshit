from __future__ import annotations

import asyncio
from typing import Any
from urllib.parse import urlparse

from tavily import TavilyClient

from app.config import Settings, get_settings
from app.schemas import EvidenceItem, validate_http_url
from app.services.retry import run_with_retries


def extract_domain(url: str) -> str:
    try:
        host = urlparse(url).netloc.lower()
        return host.removeprefix("www.")
    except Exception:
        return ""


class TavilySearchService:
    """Wrapper around Tavily Search implementing EvidenceRetrieverPort."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._client: TavilyClient | None = None

    def _get_client(self) -> TavilyClient:
        if self._client is None:
            if not self.settings.tavily_api_key:
                raise ValueError("TAVILY_API_KEY is required for evidence retrieval.")
            self._client = TavilyClient(api_key=self.settings.tavily_api_key)
        return self._client

    def _search_sync(self, query: str) -> list[EvidenceItem]:
        client = self._get_client()
        kwargs: dict[str, Any] = {
            "query": query,
            "search_depth": "advanced",
            "max_results": self.settings.tavily_max_results,
            "include_answer": False,
        }
        trusted = self.settings.trusted_domain_list
        if trusted:
            kwargs["include_domains"] = trusted

        response = client.search(**kwargs)
        raw_results = response.get("results", []) if isinstance(response, dict) else []

        items: list[EvidenceItem] = []
        seen_urls: set[str] = set()
        for entry in raw_results:
            raw_url = str(entry.get("url", "")).strip()
            try:
                url = validate_http_url(raw_url)
            except ValueError:
                continue
            if url in seen_urls:
                continue
            seen_urls.add(url)
            published = entry.get("published_date")
            items.append(
                EvidenceItem(
                    url=url,
                    title=str(entry.get("title", "")).strip(),
                    domain=extract_domain(url),
                    snippet=str(entry.get("content", "")).strip()[:800],
                    score=max(0.0, float(entry.get("score", 0.0))),
                    published_date=str(published).strip() if published else None,
                )
            )
        return items

    async def search(self, query: str) -> list[EvidenceItem]:
        return await run_with_retries(
            lambda: asyncio.to_thread(self._search_sync, query),
            max_retries=self.settings.provider_max_retries,
            base_delay=self.settings.provider_retry_base_delay,
        )
