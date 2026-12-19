import { MissingConfigurationError, type PipelineConfig } from "./config";
import { BLOCKED_DOMAINS, extractDomain, isBlockedDomain } from "./domainPolicy";
import type { EvidenceRetrieverPort } from "./ports";
import { TavilyResponseSchema } from "./providerSchemas";
import { HttpStatusError } from "./retry";
import { type EvidenceItem, EvidenceItemSchema } from "./schemas";

const MAX_SNIPPET_CHARS = 1800;

export class TavilySearchClient implements EvidenceRetrieverPort {
  constructor(private readonly config: PipelineConfig) {}

  async search(query: string, referenceDate?: string | null, signal?: AbortSignal): Promise<EvidenceItem[]> {
    if (!this.config.tavilyApiKey) {
      throw new MissingConfigurationError("TAVILY_API_KEY is required for evidence retrieval.");
    }

    const payload: Record<string, unknown> = {
      api_key: this.config.tavilyApiKey,
      query,
      search_depth: "advanced",
      max_results: Math.min(5, this.config.tavilyMaxResults),
      include_answer: false,
      exclude_domains: [...BLOCKED_DOMAINS],
    };
    if (this.config.trustedDomains.length > 0) {
      payload.include_domains = this.config.trustedDomains;
    }
    if (referenceDate) payload.end_date = referenceDate;

    // One request per planned search. Retries would exceed the mode's search budget.
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: signal ?? AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpStatusError(response.status, `Tavily search failed (${response.status}).`);
    }

    const { results } = TavilyResponseSchema.parse(await response.json());
    const items: EvidenceItem[] = [];
    for (const entry of results) {
      const parsed = EvidenceItemSchema.safeParse({ url: entry.url.trim() });
      if (!parsed.success) continue;
      const { url } = parsed.data;
      const domain = extractDomain(url);
      if (isBlockedDomain(domain)) continue;

      items.push(
        EvidenceItemSchema.parse({
          url,
          title: entry.title.trim(),
          domain,
          snippet: entry.content.trim().slice(0, MAX_SNIPPET_CHARS),
          score: entry.score,
          published_date: entry.published_date?.trim() || null,
        }),
      );
      if (items.length >= 5) break;
    }
    return items;
  }
}
