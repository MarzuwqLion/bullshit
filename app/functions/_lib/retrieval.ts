import { z } from "zod";
import { extractDomain, isBlockedDomain } from "./domainPolicy";
import { type LinkedEvidence, linkEvidence } from "./genealogy";
import type { EvidenceRetrieverPort } from "./ports";
import { connectionQueue, withDeadline } from "./retry";
import { type EvidenceItem, EvidenceItemSchema, type InvestigationMode } from "./schemas";

const querySuffixes = [
  "",
  " counterevidence fact check debunked",
  " primary records official data original source",
  " historical archive contemporaneous reporting timeline",
  " corrections retractions updated evidence",
];
export const searchBudget = { standard: 1, deep: 3, investigative: 5 };
const MAX_SOURCES = 5;

function queries(claim: string, count: number, referenceDate: string | null) {
  const cutoff = referenceDate ? ` as of ${referenceDate}` : "";
  return querySuffixes
    .slice(0, count)
    .map(suffix => `${claim.slice(0, 400 - cutoff.length - suffix.length).trimEnd()}${suffix}${cutoff}`);
}

const calendarDay = z.string().date();
const timestamp = z.string().datetime({ offset: true });
// Do not infer publication from an event date in the text or a date in the URL.
function publicationDay(raw: string | null | undefined): string | null {
  raw = raw?.trim();
  if (!raw) return null;
  if (calendarDay.safeParse(raw).success && !raw.startsWith("0000")) return raw;
  if (timestamp.safeParse(raw).success && !raw.startsWith("0000")) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return new Date(ms).toISOString().slice(0, 10);
  }
  // Reconstruct an ISO timestamp so overflow dates like 31 Feb cannot roll into March.
  const rfc = /^(?:[A-Za-z]{3}, )?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d\d:\d\d)(:\d\d)? (GMT|UTC|[+-]\d{4})$/.exec(raw);
  if (rfc) {
    const [, day, name, year, time, seconds, zone] = rfc;
    const month = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(name.toLowerCase()) + 1;
    const offset = zone === "GMT" || zone === "UTC" ? "Z" : zone;
    return publicationDay(
      `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}T${time}${seconds ?? ":00"}${offset}`,
    );
  }
  return null;
}

function selectEvidence(candidates: LinkedEvidence[], queryIndex: Map<string, number>) {
  const selected: LinkedEvidence[] = [];
  const groups = new Set<string>();
  const searches = new Set<number>();
  // Prefer new origins and coverage of each search angle, then primary records.
  // Provider rank (stable input order) breaks ties. Preserve legacy order for
  // one search with no truncation; annotations still go to the scorer.
  if (candidates.length <= MAX_SOURCES && new Set(queryIndex.values()).size <= 1) return candidates;
  while (selected.length < MAX_SOURCES && candidates.length) {
    const rank = (item: LinkedEvidence) =>
      (groups.has(item.origin_group) ? 0 : 4) +
      (searches.has(queryIndex.get(item.url)!) ? 0 : 2) +
      Number(item.primary_candidate);
    candidates.sort((a, b) => rank(b) - rank(a));
    const next = candidates.shift()!;
    groups.add(next.origin_group);
    searches.add(queryIndex.get(next.url)!);
    selected.push(next);
  }
  return selected;
}

export type RetrievalResult = Awaited<ReturnType<typeof retrieveEvidence>>;

export async function retrieveEvidence(
  retriever: EvidenceRetrieverPort,
  claim: string,
  mode: InvestigationMode,
  referenceDate: string | null,
  runDate: string,
  schedule = connectionQueue(),
  count = searchBudget[mode],
) {
  const results = await Promise.allSettled(
    queries(claim, count, referenceDate).map(query =>
      schedule(() =>
        withDeadline(10_000, async signal => {
          const batch = await retriever.search(query, referenceDate, signal);
          if (!Array.isArray(batch)) throw new Error("Invalid search results.");
          return batch.slice(0, MAX_SOURCES);
        }),
      ),
    ),
  );
  const signals: string[] = [];
  if (count < searchBudget[mode])
    signals.push("Searches were limited to fit this multi-claim check within the request budget.");
  const failed = results.filter(result => result.status === "rejected").length;
  if (failed && failed < results.length) signals.push("Some searches failed. Coverage may be incomplete.");
  const candidates = new Map<string, EvidenceItem>();
  const queryIndex = new Map<string, number>();
  const excluded = new Set<string>();
  const late = new Set<string>();
  const cutoff = referenceDate ?? runDate;
  results.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    for (const raw of result.value) {
      const parsed = EvidenceItemSchema.safeParse(raw);
      if (!parsed.success) continue;
      const item = parsed.data;
      const domain = extractDomain(item.url);
      if (!domain || isBlockedDomain(item.domain) || isBlockedDomain(domain)) continue;
      const date = publicationDay(item.published_date);
      if (date ? date > cutoff : referenceDate !== null) {
        if (date) late.add(item.url);
        excluded.add(item.url);
        continue;
      }
      if (candidates.has(item.url)) continue;
      candidates.set(item.url, { ...item, domain, published_date: date });
      queryIndex.set(item.url, index);
    }
  });
  // A conflicting late timestamp disqualifies the URL regardless of query order.
  for (const url of late) {
    candidates.delete(url);
    queryIndex.delete(url);
  }
  for (const url of candidates.keys()) excluded.delete(url);
  if (referenceDate) {
    signals.push(
      `Cutoff ${referenceDate}: publication dates are not event dates. Current excerpts may include later edits; archived versions were not checked.`,
    );
    if (excluded.size) signals.push("Excluded later publications and sources without a reliable publication date.");
  } else {
    if (excluded.size) signals.push("Excluded publications dated after this check.");
    if ([...candidates.values()].some(item => !item.published_date)) {
      signals.push("Some publication dates are unknown; the timing of those reports cannot be established.");
    }
  }
  const linked = linkEvidence([...candidates.values()], signals);
  const evidence = selectEvidence(linked, queryIndex);
  const selected = new Set(evidence.map(item => item.url));
  for (const item of evidence) item.related_urls = item.related_urls.filter(url => selected.has(url));
  return {
    evidence,
    searches_attempted: results.length,
    searches_failed: failed,
    historical_excluded: excluded.size,
    signals,
  };
}
