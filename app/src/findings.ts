import type { ClaimKind, ClaimOutcome, ClaimVerdict, VerdictTier } from "./types";

export const labels: Record<VerdictTier, string> = {
  VERIFIED: "Verified",
  MOSTLY_TRUE: "Mostly true",
  MIXED: "Mixed",
  MISLEADING: "Misleading",
  FALSE: "False",
  UNVERIFIED: "Not enough evidence",
};

const incomplete = "Check incomplete";

// The only user-facing copy for abstentions: badge, one-line export summary and card text.
const outcomes: Record<Exclude<ClaimOutcome, "assessed">, { badge: string; summary: string; detail: string }> = {
  no_sources: {
    badge: labels.UNVERIFIED,
    summary: "no relevant sources were found",
    detail: "We found no relevant sources. That doesn’t mean the claim is false.",
  },
  insufficient_evidence: {
    badge: labels.UNVERIFIED,
    summary: "the available evidence was insufficient",
    detail:
      "The available sources don’t establish whether this is true or false. Add a date, place or other context and try again.",
  },
  historical_gap: {
    badge: "Historical evidence gap",
    summary: "insufficient evidence dated by the cutoff",
    detail:
      "We couldn’t confirm that any source’s text dates from on or before your cutoff. Search shows pages as they read today, so a publication date isn’t proof. Compare with today’s evidence instead.",
  },
  review_disagreement: {
    badge: "Assessments disagree",
    summary: "assessments disagreed",
    detail: "The two assessments disagree about this evidence. We can’t draw a reliable conclusion.",
  },
  review_unavailable: {
    badge: incomplete,
    summary: "the additional review could not be completed",
    detail: "The additional review could not be completed. Try again later.",
  },
  search_unavailable: {
    badge: incomplete,
    summary: "source search was unavailable",
    detail: "Web search was unavailable. We couldn’t look for evidence.",
  },
  scoring_unavailable: {
    badge: incomplete,
    summary: "the evidence could not be assessed",
    detail: "We couldn’t assess the sources because the evaluation service was unavailable.",
  },
};

// A prediction or an untestable claim needs different advice from "add a date and try again".
const uncheckable: Record<Exclude<ClaimKind, "factual">, { summary: string; detail: string }> = {
  prediction: {
    summary: "this is a prediction that can’t be checked yet",
    detail: "This is a prediction about something that hasn’t happened yet, so it can’t be checked now.",
  },
  untestable: {
    summary: "no evidence could confirm or refute this claim",
    detail: "This claim is worded so that no evidence could confirm or refute it, so it can’t be checked.",
  },
};

// Reports saved before claim kinds existed have no kind; treat them as factual.
function withheld(claim: ClaimVerdict) {
  const evidenceGap = claim.outcome === "insufficient_evidence" || claim.outcome === "no_sources";
  return evidenceGap && claim.kind && claim.kind !== "factual" ? uncheckable[claim.kind] : undefined;
}

export function interrupted(claim: ClaimVerdict) {
  return claim.outcome !== "assessed" && outcomes[claim.outcome].badge === incomplete;
}

export function badge(claim: ClaimVerdict) {
  return claim.outcome === "assessed" ? labels[claim.tier] : outcomes[claim.outcome].badge;
}

export function summary(claim: ClaimVerdict) {
  if (claim.outcome !== "assessed") {
    return `Unverified — ${(withheld(claim) ?? outcomes[claim.outcome]).summary}.`;
  }
  return claim.tier === "UNVERIFIED" ? "Unverified — this does not mean the claim is false." : labels[claim.tier];
}

export function description(claim: ClaimVerdict) {
  if (claim.outcome !== "assessed") return (withheld(claim) ?? outcomes[claim.outcome]).detail;
  return claim.tier === "UNVERIFIED" ? outcomes.insufficient_evidence.detail : claim.reasoning;
}

export function breakdown(claims: ClaimVerdict[]) {
  const counts = new Map<string, number>();
  for (const claim of claims) {
    const label = interrupted(claim)
      ? "incomplete"
      : claim.tier === "UNVERIFIED"
        ? "unresolved"
        : labels[claim.tier].toLowerCase();
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => `${count} ${label}`).join(" · ");
}

// Factual statements in the submitted text that were never turned into a claim.
export function unchecked(statements: string[]) {
  const one = statements.length === 1;
  return (
    `We didn’t check ${one ? "one statement" : `${statements.length} statements`} in this text, ` +
    `so the overall result can’t be “${labels.VERIFIED}”. Check ${one ? "it" : "them"} separately.`
  );
}

export function headline(claims: ClaimVerdict[], skipped = 0) {
  const n = claims.length;
  if (!n) return "We didn’t find a factual claim to check.";
  const failed = claims.filter(interrupted).length;
  const unknown = claims.filter(c => c.tier === "UNVERIFIED").length;
  const disputed = claims.filter(c => c.tier === "FALSE" || c.tier === "MISLEADING");
  if (disputed.length) {
    const kinds = [...new Set(disputed.map(c => labels[c.tier].toLowerCase()))].join(" or ");
    return `${disputed.length} of ${n} claims ${disputed.length === 1 ? "is" : "are"} ${kinds}.`;
  }
  if (failed === n) return "We couldn’t complete these checks.";
  if (unknown === n) return "There isn’t enough evidence to draw a conclusion.";
  if (unknown) return `${unknown} of ${n} claims ${unknown === 1 ? "remains" : "remain"} unresolved.`;
  if (claims.some(c => c.tier === "MIXED")) return "The findings are mixed.";
  const scope = skipped ? `the ${n === 1 ? "claim" : `${n} claims`} we checked` : `all ${n} claims`;
  return `The evidence supports ${scope}${claims.some(c => c.tier === "MOSTLY_TRUE") ? ", with caveats" : ""}.`;
}

export function passages(text: string, claims: ClaimVerdict[]) {
  // Do not highlight paraphrases or guess which repeated occurrence was meant.
  const ranges = claims
    .flatMap((claim, index) => {
      const quote = claim.original_quote || claim.text;
      const start = text.indexOf(quote);
      if (!quote || start < 0 || start !== text.lastIndexOf(quote)) return [];
      return [{ start, end: start + quote.length, index }];
    })
    .sort((a, b) => a.start - b.start);
  return ranges.filter(
    (range, i) => !ranges.some((other, j) => i !== j && range.start < other.end && range.end > other.start),
  );
}

export function displayDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
}
