import { summary } from "./findings";
import type { ClaimVerdict, FeedbackIssue, VerificationReport } from "./types";

// Plain-text exports of a report. Everything here is pure so it can be tested
// for privacy: no model scores, identifiers or links parsed from generated prose.

export interface ReportExport {
  report: VerificationReport;
  claim?: ClaimVerdict;
  example?: boolean;
}

export function sourceHost(url: string) {
  if (!/^https?:\/\//i.test(url) || /[\s\\]/.test(url)) return;
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return parsed.hostname;
  } catch {
    return;
  }
}

// Match the numbered evidence in ClaimCard, including its two featured sources.
export function evidenceOrder(claim: ClaimVerdict) {
  const cited = new Set(claim.citations);
  const sources = [...claim.sources].sort((a, b) => Number(cited.has(b.url)) - Number(cited.has(a.url)));
  const negative = claim.tier === "FALSE" || claim.tier === "MISLEADING";
  const order = negative ? ["refutes", "supports"] : ["supports", "refutes"];
  const primary = order.flatMap(stance => sources.filter(s => s.stance === stance).slice(0, 1));
  const rest = sources.filter(source => !primary.includes(source));
  return { primary, rest, ordered: [...primary, ...rest], cited };
}

export function shareableExplanation(claim: ClaimVerdict) {
  if (
    claim.tier === "UNVERIFIED" ||
    !claim.sources.some(s => claim.citations.includes(s.url) && sourceHost(s.url)) ||
    /(?:\w+:\/\/|www\.|\[unverified-link-removed\]|\d+\s*\/\s*100)/i.test(claim.reasoning)
  )
    return "";
  return claim.reasoning;
}

// Never parse links out of model prose or use citation strings as link targets.
function findingText(claim: ClaimVerdict) {
  const links = new Map<string, string>();
  const { ordered, cited } = evidenceOrder(claim);
  for (const [index, { url, stance }] of ordered.entries()) {
    if (!sourceHost(url) || links.has(url)) continue;
    links.set(url, `[${index + 1}] ${cited.has(url) ? "cited, " : ""}${stance}: ${url}`);
  }
  // Only include a grounded explanation. Link targets belong in the source list,
  // never in a copied passage of generated prose.
  const explanation = shareableExplanation(claim);
  return [
    `Claim: ${claim.text}`,
    `Finding: ${summary(claim)}`,
    ...(explanation ? [`Evidence: ${explanation}`] : []),
    links.size ? "Sources:" : "No source links available.",
    ...links.values(),
  ].join("\n");
}

export function reportDate(report: VerificationReport) {
  return report.reference_date ? `Evidence through ${report.reference_date}` : `As of ${report.as_of_date}`;
}

export function canIncludeSubmission({ report, claim, example }: ReportExport) {
  return !claim && !example && report.input_type === "text" && !!report.extracted_text.trim();
}

export function reportText(props: ReportExport, includeSubmission = false) {
  const { report, claim, example } = props;
  const claims = claim ? [claim] : report.claims;
  const parts = [`${example ? "Example fact-check" : "Fact-check"} · ${reportDate(report)}`];
  if (!claims.length) parts.push("No checkable claims were identified.");
  claims.forEach((item, index) => {
    parts.push(`${claims.length > 1 ? `${index + 1}. ` : ""}${findingText(item)}`);
  });
  // A count only: the statements are submitted text, which is exported only on request.
  const skipped = claim ? 0 : (report.unchecked_statements?.length ?? 0);
  if (skipped) {
    parts.push(`Not checked: ${skipped} other ${skipped === 1 ? "statement" : "statements"} in the submitted text.`);
  }
  if (includeSubmission && canIncludeSubmission(props)) {
    parts.push(`Submitted text:\n${report.extracted_text}`);
  }
  return parts.join("\n\n");
}

export const feedbackIssues: Record<FeedbackIssue, string> = {
  misunderstanding: "The claim was misunderstood.",
  irrelevant: "A source is irrelevant.",
  context: "Important context is missing.",
  outdated: "The information is outdated.",
};

// Only export positions and fixed labels, never identifiers, free text or domains.
export function feedbackText(
  { report, claim }: { report: VerificationReport; claim: ClaimVerdict },
  issue: FeedbackIssue,
  sourceIndex?: number,
) {
  const index = report.claims.findIndex(item => item.claim_id === claim.claim_id);
  const lines = [
    "Fact-check feedback",
    `${index >= 0 ? `Claim ${index + 1}` : "Claim"}: ${summary(claim)}`,
    feedbackIssues[issue],
  ];
  if (issue === "irrelevant" && sourceIndex !== undefined && claim.sources[sourceIndex]) {
    lines.push(`Source ${sourceIndex + 1} in this claim’s source list.`);
  }
  return lines.join("\n");
}
