import type { IndependentReviewerPort } from "./ports";
import { withDeadline } from "./retry";
import { type CitedSource, ReviewDecisionSchema } from "./schemas";

export async function adjudicate(
  reviewer: IndependentReviewerPort,
  claim: string,
  sources: CitedSource[],
  date: string,
  score: number,
): Promise<"agreed" | "disagreed" | "unavailable"> {
  // Blind review: no Jev scores, stances, tier, generated reasoning or other claims.
  const evidence = sources.map((item, index) => ({
    id: `S${index + 1}`,
    title: item.title,
    domain: item.domain,
    snippet: item.snippet,
    published_date: item.published_date,
    origin_group: item.origin_group,
    primary_candidate: item.primary_candidate,
  }));
  const byId = new Map(evidence.map((item, index) => [item.id, sources[index].stance]));
  try {
    const result = await withDeadline(15_000, signal => reviewer.reviewClaim(claim, evidence, date, signal));
    const { decision, source_ids: ids } = ReviewDecisionSchema.parse(result);
    if (new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) return "unavailable";
    if (decision === "insufficient") return "disagreed";
    if (!ids.length) return "unavailable";
    const expected = score >= 60 ? "supports" : score < 40 ? "refutes" : "mixed";
    if (decision !== expected) return "disagreed";
    const cited = new Set(ids.map(id => byId.get(id)));
    const grounded = decision === "mixed" ? cited.has("supports") && cited.has("refutes") : cited.has(decision);
    return grounded ? "agreed" : "disagreed";
  } catch {
    return "unavailable";
  }
}
