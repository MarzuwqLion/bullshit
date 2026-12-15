import type { PipelineConfig } from "./config";
import { BLOCKED_DOMAINS, extractDomain, isBlockedDomain } from "./domainPolicy";
import type { EvidenceRetrieverPort } from "./ports";
import { HttpStatusError, runWithRetries } from "./retry";
import { EvidenceItemSchema, validateHttpUrl, type EvidenceItem } from "./schemas";

const MAX_SNIPPET_CHARS = 1800;

interface TavilyRawResult {
  url?: string;
  title?: string;
  content?: string;
  score?: number;
  published_date?: string;
}

export class TavilySearchClient implements EvidenceRetrieverPort {
  constructor(private readonly config: PipelineConfig) {}

  async search(query: string): Promise<EvidenceItem[]> {
    if (!this.config.tavilyApiKey) {
      throw new Error("TAVILY_API_KEY is required for evidence retrieval.");
    }

    const payload: Record<string, unknown> = {
      api_key: this.config.tavilyApiKey,
      query,
      search_depth: "advanced",
      max_results: this.config.tavilyMaxResults,
      include_answer: false,
      exclude_domains: [...BLOCKED_DOMAINS],
    };
    if (this.config.trustedDomains.length > 0) {
      payload.include_domains = this.config.trustedDomains;
    }

    return runWithRetries(
      async () => {
        const response = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new HttpStatusError(
            response.status,
            `Tavily search failed (${response.status}): ${detail.slice(0, 300)}`
          );
        }

        const data = (await response.json()) as { results?: TavilyRawResult[] };
        const rawResults = Array.isArray(data.results) ? data.results : [];
        const items: EvidenceItem[] = [];
        const seen = new Set<string>();

        for (const entry of rawResults) {
          const rawUrl = String(entry.url ?? "").trim();
          let url: string;
          try {
            url = validateHttpUrl(rawUrl);
          } catch {
            continue;
          }
          if (seen.has(url)) continue;

          const domain = extractDomain(url);
          if (isBlockedDomain(domain)) continue;

          seen.add(url);
          items.push(
            EvidenceItemSchema.parse({
              url,
              title: String(entry.title ?? "").trim(),
              domain,
              snippet: String(entry.content ?? "").trim().slice(0, MAX_SNIPPET_CHARS),
              score: Math.max(0, Number(entry.score ?? 0)),
              published_date: entry.published_date ? String(entry.published_date).trim() : null,
            })
          );
        }

        return items;
      },
      this.config.providerMaxRetries,
      this.config.providerRetryBaseDelayMs
    );
  }
}
