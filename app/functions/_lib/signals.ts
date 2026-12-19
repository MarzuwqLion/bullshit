import type { EvidenceItem } from "./schemas";

function display(n: number): string {
  return Number(n.toPrecision(6)).toString();
}

function statistic(text: string): string | null {
  const change = /\bfrom\s+(\d{1,6}(?:\.\d{1,6})?)\s*%\s+to\s+(\d{1,6}(?:\.\d{1,6})?)\s*%/i.exec(text);
  if (change) {
    const start = Number(change[1]);
    const difference = Number(change[2]) - start;
    const relative =
      start === 0
        ? "relative change is undefined from zero"
        : `relative change is ${display((100 * difference) / start)}%`;
    const units = Math.abs(difference) === 1 ? "point" : "points";
    return `Statistics: the stated rates differ by ${display(difference)} percentage ${units}; ${relative}. Check that the populations match.`;
  }
  const fraction = /(?<![\w.,-])(\d{1,12})\s+(out of|in)\s+(\d{1,12})(?!\w|[.,]\d)/i.exec(text);
  if (fraction) {
    const count = Number(fraction[1]);
    const total = Number(fraction[3]);
    if (fraction[2].toLowerCase() === "in" && total >= 1800 && total <= 2100) return null;
    if (total && count <= total) {
      return `Statistics: the stated ratio equals ${display((100 * count) / total)}%. Check the sample and denominator.`;
    }
  }
  if (/\d\s*%|\b(?:percent(?:age)?|doubled|tripled|halved|per capita)\b/i.test(text)) {
    return "Statistics: check the baseline, denominator and comparison period; relative and absolute changes differ.";
  }
  return null;
}

function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// These checks generate reading prompts only. They never enter model inputs or scoring.
export function manipulationSignals(
  claim: string,
  original: string,
  evidence: EvidenceItem[],
  date?: string,
): string[] {
  const text = original || claim;
  const signals: string[] = [];
  const stat = statistic(text);
  if (stat) signals.push(stat);
  if (
    /\b(?:caus(?:e[sd]?|ing)|due to|led to|because of|results? in|resulted in|responsible for|proves? that|triggered|prevent(?:s|ed)?|cures?)\b/i.test(
      text,
    )
  ) {
    const observational = evidence.some(item =>
      /\b(?:observational|association|correlation|associated with)\b/i.test(item.snippet),
    );
    signals.push(
      observational
        ? "Causality: an excerpt mentions an association or observational evidence. Check for confounders before inferring cause."
        : "Causality: timing alone does not establish cause. Check the study design and alternative explanations.",
    );
  }
  const quote = normalize(/["“]([^"”\n]{4,500})["”]/.exec(text)?.[1] ?? "");
  if (quote) {
    const matches = evidence.filter(item => ` ${normalize(item.snippet)} `.includes(` ${quote} `)).length;
    signals.push(
      `Quotation: wording matched ${matches} of ${evidence.length} excerpts after normalization. Check the speaker and full context; snippets cannot authenticate a quotation.`,
    );
  }
  if (
    /\b(?:everyone|nobody|always|never|all|none|every|only|no one|cover[- ]?up|they (?:hide|won't tell|don['’]t want you to know)|undeniable|without exception)\b/i.test(
      text,
    )
  ) {
    signals.push(
      "Narrative: check whether exceptions, omitted context or a different time window would change the framing.",
    );
  }
  if (date && /\b(?:now|currently|today|yesterday|last (?:week|month|year))\b/i.test(text)) {
    signals.push(
      `Relative timing: this check uses ${date}. Verify the original posting date before interpreting relative dates.`,
    );
  }
  if (evidence.some(item => !item.published_date)) {
    signals.push("Timing: some sources lack a usable publication date, so their timing is uncertain.");
  }
  return signals;
}
