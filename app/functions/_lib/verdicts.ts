import type { ClaimOutcome, ClaimVerdict, InvestigationDetails, SourceStance, VerdictTier } from "./schemas";

export interface AtomicClaim {
  claim_id: string;
  text: string;
  original_quote: string;
}

const URL_PATTERN = /(?:https?:\/\/|\b[a-z][a-z0-9+.-]*:\/\/|javascript:|data:|mailto:)[^\s)\]}>"']+/gi;

export function sanitizeInlineUrls(text: string, allowedUrls: ReadonlySet<string>): string {
  return text.replace(URL_PATTERN, rawUrl => {
    if (allowedUrls.has(rawUrl)) return rawUrl;
    const trimmed = rawUrl.replace(/[.,;]+$/, "");
    const trailing = rawUrl.slice(trimmed.length);
    return allowedUrls.has(trimmed) ? rawUrl : `[unverified-link-removed]${trailing}`;
  });
}

export function scoreToTier(score: number): VerdictTier {
  if (score >= 80) return "VERIFIED";
  if (score >= 60) return "MOSTLY_TRUE";
  if (score >= 40) return "MIXED";
  if (score >= 20) return "MISLEADING";
  return "FALSE";
}

export function parseStance(raw: string): SourceStance {
  return raw === "supports" || raw === "refutes" || raw === "context" ? raw : "context";
}

// Keep a quote only when it identifies exactly one passage of the text.
export function uniqueQuote(text: string, quote: string | undefined): string {
  if (!quote?.trim()) return "";
  const index = text.indexOf(quote);
  return index !== -1 && index === text.lastIndexOf(quote) ? quote : "";
}

const unavailableReasons = {
  no_sources: "We found no usable sources for this claim.",
  search_unavailable: "We couldn't search for sources for this claim. Please try again later.",
  scoring_unavailable: "We couldn't assess the evidence for this claim. Please try again later.",
  insufficient_evidence: "The sources didn't provide enough direct evidence to confirm or refute this claim.",
  historical_gap: "We found no usable evidence with a reliable publication date on or before the cutoff.",
  review_disagreement: "The independent review did not confirm the assessment from the available evidence.",
  review_unavailable: "The independent review could not be completed reliably. Please try again later.",
} satisfies Record<Exclude<ClaimOutcome, "assessed">, string>;

export type Abstention = keyof typeof unavailableReasons;

export function unverified(
  claim: AtomicClaim,
  outcome: Abstention,
  investigation?: InvestigationDetails,
): ClaimVerdict {
  return {
    ...claim,
    outcome,
    investigation,
    tier: "UNVERIFIED",
    truth_score: 0,
    truth_probability: 0,
    evidence_sufficiency: 0,
    reasoning: unavailableReasons[outcome],
    sources: [],
    citations: [],
    citation_passages: [],
  };
}
