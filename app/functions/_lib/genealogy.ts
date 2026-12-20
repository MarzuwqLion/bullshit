import { extractDomain, publisherKey, sourceTier } from "./domainPolicy";
import type { CitedSource, EvidenceItem } from "./schemas";

export type LinkedEvidence = EvidenceItem &
  Pick<CitedSource, "origin_group" | "attribution" | "primary_candidate" | "related_urls" | "tier">;

function fingerprint(snippet: string) {
  const words =
    snippet
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const pairs = new Set(words.slice(1).map((word, i) => `${words[i]} ${word}`));
  return { text: words.join(" "), pairs };
}

function overlaps(a: ReturnType<typeof fingerprint>, b: ReturnType<typeof fingerprint>): boolean {
  if (!a.text || !b.text) return false;
  if (a.text === b.text) return true;
  const shorter = Math.min(a.pairs.size, b.pairs.size);
  if (shorter < 6) return false;
  let shared = 0;
  for (const pair of a.pairs) if (b.pairs.has(pair)) shared++;
  // Allow small edits and a longer copy with added introduction or footer.
  return (2 * shared) / (a.pairs.size + b.pairs.size) >= 0.7 || shared / shorter >= 0.85;
}

const agencies = new Map([
  ["reuters", "reuters.com"],
  ["associated press", "apnews.com"],
  ["ap news", "apnews.com"],
  ["ap", "apnews.com"],
  ["afp", "afp.com"],
  ["agence france-presse", "afp.com"],
]);
const wireCredits = [...agencies].map(([name, domain]) => ({
  pattern: new RegExp(
    `(?:^|\\(|\\bby |\\bvia |\\bto |\\bfrom |\\bsource: |\\bcredit: |© |[-|] )(?:the )?${name}\\b|\\b${name} (?:reports?|reported|said)\\b`,
    "im",
  ),
  domain,
}));
const credit =
  /\b(?:according to|cites?|citing|via|source:|credit:|reported by|syndicated (?:by|from)|originally (?:published|reported) (?:by|in)|republished from|courtesy of)\s+(?:the\s+)?/gi;

function references(item: EvidenceItem, publishers: string[]) {
  const text = `${item.title}\n${item.snippet}`;
  const refs = new Set<string>();
  const own = publisherKey(item.domain);
  for (const { pattern, domain } of wireCredits) {
    if (pattern.test(text)) refs.add(domain);
  }
  for (const url of text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []) {
    const domain = extractDomain(url.replace(/[.,;]+$/, ""));
    if (domain) refs.add(publisherKey(domain));
  }
  for (const match of text.matchAll(credit)) {
    const rest = text.slice(match.index! + match[0].length);
    const domain = /^(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i.exec(rest)?.[0];
    if (domain) {
      refs.add(publisherKey(domain.toLowerCase()));
      continue;
    }
    const name = /^[A-Z][\w-]*(?:[ \t]+[A-Z][\w-]*){0,4}/.exec(rest)?.[0].toLowerCase();
    if (!name) continue;
    const key = name.replace(/[\s-]/g, "");
    const publisher = publishers.find(host => host.split(".")[0].replace(/-/g, "") === key);
    refs.add(agencies.get(name) ?? publisher ?? `name:${key}`);
  }
  refs.delete(own);
  return [...refs];
}

function primaryCandidate(item: EvidenceItem): boolean {
  return (
    /(?:\.gov|\.mil|\.int|\.gov\.uk|\.gov\.au)$/.test(item.domain) ||
    /\b(?:original (?:study|research)|official (?:statistics|statement|record)|court (?:filing|opinion)|transcript|dataset|press release|clinical trial|annual report|regulatory filing)\b/i.test(
      item.title,
    ) ||
    /\/(?:doi|datasets?|transcripts?|filings?)\//i.test(new URL(item.url).pathname)
  );
}

function hasCycle(edges: number[][]): boolean {
  const active = new Set<number>();
  const visited = new Set<number>();
  function visit(index: number): boolean {
    if (active.has(index)) return true;
    if (visited.has(index)) return false;
    visited.add(index);
    active.add(index);
    const cycle = edges[index].some(visit);
    active.delete(index);
    return cycle;
  }
  return edges.some((_, index) => visit(index));
}

// Cluster all eligible candidates before truncation: an omitted bridge can still
// reveal a shared origin. Only directed attribution edges can establish a cycle.
export function linkEvidence(items: EvidenceItem[], signals: string[]): LinkedEvidence[] {
  const publishers = items.map(item => publisherKey(item.domain));
  const refs = items.map(item => references(item, publishers));
  const prints = items.map(item => fingerprint(item.snippet));
  const edges = refs.map(origins => publishers.flatMap((host, j) => (origins.includes(host) ? [j] : [])));
  const groups = items.map((_, i) => i);
  const copies = new Set<number>();
  for (let i = 0; i < items.length; i++) {
    for (let j = 0; j < i; j++) {
      const duplicate = overlaps(prints[i], prints[j]);
      if (duplicate) copies.add(i).add(j);
      if (
        duplicate ||
        publishers[i] === publishers[j] ||
        edges[i].includes(j) ||
        edges[j].includes(i) ||
        refs[i].some(origin => refs[j].includes(origin))
      ) {
        const from = groups[i];
        const to = groups[j];
        for (let k = 0; k < groups.length; k++) if (groups[k] === from) groups[k] = to;
      }
    }
  }
  if (hasCycle(edges)) signals.push("Possible circular sourcing: retrieved pages refer back to one another.");
  if (refs.some(origins => origins.length))
    signals.push("Attribution or syndication may indicate reliance on another source.");
  if (copies.size) signals.push("Matching or near-duplicate excerpts may be syndicated copies.");
  if (items.length > 1)
    signals.push("Source groups are estimates from publishers, attribution and excerpts, not proof of independence.");
  return items.map((item, i) => ({
    ...item,
    origin_group: `group_${groups[i] + 1}`,
    attribution: refs[i].length
      ? `Possible attribution: ${refs[i]
          .slice(0, 3)
          .map(key => key.replace(/^name:/, ""))
          .join(", ")}`
      : copies.has(i)
        ? "Similar excerpt; original publisher uncertain."
        : "",
    primary_candidate: primaryCandidate(item),
    tier: sourceTier(item.domain),
    related_urls: edges[i].map(j => items[j].url),
  }));
}
