import { z } from "zod";
import { extractDomain, isBlockedDomain, sourceTier } from "./domainPolicy";
import { type LinkedEvidence, linkEvidence } from "./genealogy";
import type { EvidenceRetrieverPort, SearchTopic } from "./ports";
import { connectionQueue, withDeadline } from "./retry";
import {
  type EvidenceItem,
  EvidenceItemSchema,
  type InvestigationMode,
  MAX_CLAIM_SOURCES,
  type SourceTier,
} from "./schemas";

const angles = [
  "",
  " counterevidence fact check debunked",
  " primary records official data original source",
  " historical archive contemporaneous reporting timeline",
  " corrections retractions updated evidence",
];
export const searchBudget = { standard: 1, deep: 3, investigative: 5 };
// One bounded second pass may add this many searches for a claim (ADR-007).
export const SECOND_PASS_SEARCHES = 2;
const sourceLimit: Record<InvestigationMode, number> = {
  standard: 5,
  deep: MAX_CLAIM_SOURCES,
  investigative: MAX_CLAIM_SOURCES,
};
// Candidates kept from each search before selection.
const MAX_CANDIDATES = 20;
// Origin grouping compares every pair of candidates, so its CPU cost grows with the square of
// the pool. Only the strongest candidates are grouped, which keeps that cost near what it was
// when each search returned five results.
const MAX_LINKED = 30;
const DAY_MS = 86_400_000;

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

// Where the event a claim is about sits relative to the check date. The atomizer supplies
// YYYY, YYYY-MM or YYYY-MM-DD; anything else means the claim is undated.
export interface EventTiming {
  dated: boolean;
  recent: boolean;
  future: boolean;
}

export function eventTiming(eventDate: string | undefined, asOf: string): EventTiming {
  const match = /^(\d{4})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?)?$/.exec(eventDate?.trim() ?? "");
  if (!match || match[1] === "0000") return { dated: false, recent: false, future: false };
  const [, year, month, day] = match;
  const start = `${year}-${month ?? "01"}-${day ?? "01"}`;
  const end = `${year}-${month ?? "12"}-${day ?? "31"}`;
  return {
    dated: true,
    // Reported within the past year, or scheduled soon enough to be in the news already.
    recent: end >= shiftDay(asOf, -365) && start <= shiftDay(asOf, 90),
    future: start > asOf,
  };
}

interface PlannedSearch {
  query: string;
  topic: SearchTopic;
}

// The ordered searches a claim can use across both passes. A claim about a recent event
// leads with the news index, then repeats the plain query on the general index.
function plannedSearches(claim: string, recent: boolean, referenceDate: string | null): PlannedSearch[] {
  const cutoff = referenceDate ? ` as of ${referenceDate}` : "";
  const text = (suffix: string) => `${claim.slice(0, 400 - cutoff.length - suffix.length).trimEnd()}${suffix}${cutoff}`;
  const general = angles.map((suffix): PlannedSearch => ({ query: text(suffix), topic: "general" }));
  return recent ? [{ query: text(""), topic: "news" }, ...general] : general;
}

export function plannedSearchCount(recent: boolean): number {
  return angles.length + Number(recent);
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

const tierValue: Record<SourceTier, number> = { reference: 3, established: 2, unknown: 1, low: 0 };

// Self-published pages go last, since they can never be direct evidence. Otherwise pick
// stronger publishers and new estimated origins first, then the provider's relevance score.
// A new search angle and a possible primary record only break ties, so a page found by an
// extra angle can no longer displace the best match for the claim itself. Input order
// (provider rank) settles anything left.
function selectEvidence(candidates: LinkedEvidence[], queryIndex: Map<string, number>, limit: number) {
  const pool = [...candidates];
  const selected: LinkedEvidence[] = [];
  const groups = new Set<string>();
  const searches = new Set<number>();
  const rank = (item: LinkedEvidence) => [
    Number(item.tier !== "low"),
    2 * tierValue[item.tier] + (groups.has(item.origin_group) ? 0 : 3),
    item.score,
    Number(!searches.has(queryIndex.get(item.url)!)),
    Number(item.primary_candidate),
  ];
  while (selected.length < limit && pool.length) {
    let best = 0;
    let bestRank = rank(pool[0]);
    for (let i = 1; i < pool.length; i += 1) {
      const candidate = rank(pool[i]);
      const differs = candidate.findIndex((value, key) => value !== bestRank[key]);
      if (differs !== -1 && candidate[differs] > bestRank[differs]) {
        best = i;
        bestRank = candidate;
      }
    }
    const [next] = pool.splice(best, 1);
    groups.add(next.origin_group);
    searches.add(queryIndex.get(next.url)!);
    selected.push(next);
  }
  return selected;
}

export interface RetrievalRequest {
  claim: string;
  mode: InvestigationMode;
  // The claim is about an event from the past year. Ignored when a cutoff is set.
  recent: boolean;
  referenceDate: string | null;
  runDate: string;
  // Searches allowed in this pass, when the request budget grants fewer than the mode's.
  count?: number;
  // The first pass, when this is the second. Its candidates stay eligible.
  previous?: RetrievalResult;
}

// Every eligible candidate seen so far, so a second pass selects from both passes together.
interface CandidatePool {
  candidates: Map<string, EvidenceItem>;
  queryIndex: Map<string, number>;
  excluded: Set<string>;
  late: Set<string>;
  limited: boolean;
}

export interface RetrievalResult {
  evidence: LinkedEvidence[];
  searches_attempted: number;
  searches_failed: number;
  historical_excluded: number;
  second_pass: boolean;
  signals: string[];
  pool: CandidatePool;
}

export async function retrieveEvidence(
  retriever: EvidenceRetrieverPort,
  request: RetrievalRequest,
  schedule = connectionQueue(),
): Promise<RetrievalResult> {
  const { claim, mode, referenceDate, runDate, previous } = request;
  const budget = previous ? SECOND_PASS_SEARCHES : searchBudget[mode];
  const count = Math.min(request.count ?? budget, budget);
  const skip = previous?.searches_attempted ?? 0;
  const planned = plannedSearches(claim, request.recent && !referenceDate, referenceDate).slice(skip, skip + count);
  const results = await Promise.allSettled(
    planned.map(({ query, topic }) =>
      schedule(() =>
        withDeadline(10_000, async signal => {
          const batch = await retriever.search(query, referenceDate, signal, topic);
          if (!Array.isArray(batch)) throw new Error("Invalid search results.");
          return batch.slice(0, MAX_CANDIDATES);
        }),
      ),
    ),
  );
  const pool: CandidatePool = {
    candidates: new Map(previous?.pool.candidates),
    queryIndex: new Map(previous?.pool.queryIndex),
    excluded: new Set(previous?.pool.excluded),
    late: new Set(previous?.pool.late),
    limited: previous?.pool.limited ?? count < budget,
  };
  const attempted = skip + results.length;
  const failed = (previous?.searches_failed ?? 0) + results.filter(result => result.status === "rejected").length;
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
        if (date) pool.late.add(item.url);
        pool.excluded.add(item.url);
        continue;
      }
      if (pool.candidates.has(item.url)) continue;
      pool.candidates.set(item.url, { ...item, domain, published_date: date });
      pool.queryIndex.set(item.url, skip + index);
    }
  });
  // A conflicting late timestamp disqualifies the URL regardless of query order.
  for (const url of pool.late) {
    pool.candidates.delete(url);
    pool.queryIndex.delete(url);
  }
  for (const url of pool.candidates.keys()) pool.excluded.delete(url);

  const signals: string[] = [];
  if (pool.limited) signals.push("Searches were limited to fit this multi-claim check within the request budget.");
  if (failed && failed < attempted) signals.push("Some searches failed. Coverage may be incomplete.");
  if (referenceDate) {
    signals.push(
      `Cutoff ${referenceDate}: publication dates are not event dates. Current excerpts may include later edits; archived versions were not checked.`,
    );
    if (pool.excluded.size) {
      signals.push("Excluded later publications and sources without a reliable publication date.");
    }
  } else {
    if (pool.excluded.size) signals.push("Excluded publications dated after this check.");
    if ([...pool.candidates.values()].some(item => !item.published_date)) {
      signals.push("Some publication dates are unknown; the timing of those reports cannot be established.");
    }
  }
  const strongest = [...pool.candidates.values()]
    .map((item, order) => ({ item, order, tier: tierValue[sourceTier(item.domain)] }))
    .sort((a, b) => b.tier - a.tier || b.item.score - a.item.score || a.order - b.order)
    .slice(0, MAX_LINKED)
    // Back to provider order, which settles ties during selection.
    .sort((a, b) => a.order - b.order)
    .map(entry => entry.item);
  const linked = linkEvidence(strongest, signals);
  const evidence = selectEvidence(linked, pool.queryIndex, previous ? MAX_CLAIM_SOURCES : sourceLimit[mode]);
  const selected = new Set(evidence.map(item => item.url));
  for (const item of evidence) item.related_urls = item.related_urls.filter(url => selected.has(url));
  return {
    evidence,
    searches_attempted: attempted,
    searches_failed: failed,
    historical_excluded: pool.excluded.size,
    second_pass: !!previous,
    signals,
    pool,
  };
}
