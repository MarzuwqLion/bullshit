import type { ClaimKind, ClaimOutcome, ClaimVerdict, InvestigationDetails, SourceStance, VerdictTier } from "./schemas";

export interface AtomicClaim {
  claim_id: string;
  text: string;
  original_quote: string;
  kind: ClaimKind;
}

// The atomizer's label, checked against the event date: an event dated after the check is a
// prediction, and a claim about a date that has already passed is not.
export function claimKind(raw: string | undefined, timing: { dated: boolean; future: boolean }): ClaimKind {
  if (raw === "untestable") return "untestable";
  if (timing.dated) return timing.future ? "prediction" : "factual";
  return raw === "prediction" ? "prediction" : "factual";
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

const subject = "(?:(?:this|the)\\s+(?:claim|statement)\\s+is\\s+(?:(?!not\\b)\\w+\\s+)?)";
const denial = "(?:false|incorrect|inaccurate|untrue|not\\s+true|wrong|a\\s+myth|debunked)";
const affirmation = "(?:true|correct|accurate|confirmed|verified)";
// "False." or "The claim is false ..." as an opening. A bare word must end the sentence, so
// "True figures, wrong conclusion" is not read as a verdict.
const opensWith = (word: string) => new RegExp(`^\\W*(?:${subject}${word}\\b|${word}\\s*(?:[.!:;,]|$))`, "i");
const denies = opensWith(denial);
const affirms = opensWith(affirmation);

// The label is displayed beside the explanation, so an explanation that opens by announcing
// the opposite verdict must not be shown. Middle tiers can legitimately open either way.
export function contradictsTier(text: string, tier: VerdictTier): boolean {
  if (tier === "VERIFIED" || tier === "MOSTLY_TRUE") return denies.test(text);
  return tier === "FALSE" && affirms.test(text);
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
