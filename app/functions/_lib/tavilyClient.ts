import { MissingConfigurationError, type PipelineConfig } from "./config";
import { BLOCKED_DOMAINS, extractDomain, isBlockedDomain, PREFERRED_DOMAINS } from "./domainPolicy";
import type { EvidenceRetrieverPort, SearchTopic } from "./ports";
import { TavilyResponseSchema } from "./providerSchemas";
import { HttpStatusError } from "./retry";
import { type EvidenceItem, EvidenceItemSchema } from "./schemas";

const MAX_SNIPPET_CHARS = 1800;

export class TavilySearchClient implements EvidenceRetrieverPort {
  constructor(private readonly config: PipelineConfig) {}

  async search(
    query: string,
    referenceDate?: string | null,
    signal?: AbortSignal,
    topic: SearchTopic = "general",
  ): Promise<EvidenceItem[]> {
    if (!this.config.tavilyApiKey) {
      throw new MissingConfigurationError("TAVILY_API_KEY is required for evidence retrieval.");
    }

    const maxResults = Math.min(20, this.config.tavilyMaxResults);
    const payload: Record<string, unknown> = {
      query,
      topic,
      search_depth: "advanced",
      max_results: maxResults,
      include_answer: false,
      // The general index returns no dates unless asked.
      include_published_date: true,
      exclude_domains: [...BLOCKED_DOMAINS],
    };
    // TRUSTED_DOMAINS is an operator's hard allowlist. Otherwise prefer strong publishers
    // while still searching the rest of the web.
    if (this.config.trustedDomains.length > 0) {
      payload.include_domains = this.config.trustedDomains;
    } else if (this.config.preferDomains) {
      payload.include_domains = [...PREFERRED_DOMAINS];
      payload.include_domains_mode = "prefer";
    }
    if (referenceDate) payload.end_date = referenceDate;

    // One request per planned search. Retries would exceed the mode's search budget.
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      redirect: "manual",
      headers: { Authorization: `Bearer ${this.config.tavilyApiKey}`, "Content-Type": "application/json" },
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
          // Tavily's date says when a page first appeared, while the excerpt is the page as it
          // reads today. That cannot vouch for the text under a cutoff (see ports.ts), so no
          // date is returned and retrieval sets the result aside.
          published_date: referenceDate ? null : entry.published_date?.trim() || null,
        }),
      );
      if (items.length >= maxResults) break;
    }
    return items;
  }
}
