import type { CitedSource } from "./schemas";

/**
 * Satire, parody, and unverified social-echo domains excluded from factual verification.
 */
export const BLOCKED_DOMAINS: readonly string[] = [
  "theonion.com",
  "babylonbee.com",
  "clickhole.com",
  "duffelblog.com",
  "worldnewsdailyreport.com",
  "thebeaverton.com",
  "waterfordwhispersnews.com",
  "empirenews.net",
  "nationalreport.net",
  "reddit.com",
  "quora.com",
  "tiktok.com",
  "4chan.org",
];

/**
 * High-trust primary, wire, academic, official documentation, and dedicated fact-check domains
 * that can independently corroborate a VERIFIED (80+) rating.
 */
export const HIGH_TRUST_DOMAINS: ReadonlySet<string> = new Set([
  "reuters.com",
  "apnews.com",
  "bbc.com",
  "bbc.co.uk",
  "nature.com",
  "science.org",
  "nejm.org",
  "thelancet.com",
  "who.int",
  "un.org",
  "snopes.com",
  "politifact.com",
  "factcheck.org",
  "fullfact.org",
  "afp.com",
  "britannica.com",
  "nasa.gov",
  "cdc.gov",
  "nih.gov",
  "docs.python.org",
]);

const HIGH_TRUST_TLD_SUFFIXES = [".gov", ".edu", ".mil", ".int"];

// Keep the publisher heuristic in sync with the Python workflow.
const MULTI_LEVEL_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "gov.uk",
  "ac.uk",
  "net.uk",
  "com.au",
  "net.au",
  "org.au",
  "edu.au",
  "gov.au",
  "co.nz",
  "co.jp",
  "co.in",
  "co.za",
  "com.br",
  "com.cn",
  "com.mx",
]);

export function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/\.+$/, "");
}

export function extractDomain(url: string): string {
  try {
    return normalizeDomain(new URL(url).hostname);
  } catch {
    return "";
  }
}

export function isBlockedDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  if (!norm) return false;
  return BLOCKED_DOMAINS.some(blocked => norm === blocked || norm.endsWith(`.${blocked}`));
}

export function isHighTrustDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  if (!norm) return false;
  if (HIGH_TRUST_TLD_SUFFIXES.some(suffix => norm.endsWith(suffix))) {
    return true;
  }
  for (const trusted of HIGH_TRUST_DOMAINS) {
    if (norm === trusted || norm.endsWith(`.${trusted}`)) {
      return true;
    }
  }
  return false;
}

export function publisherKey(hostname: string): string {
  const labels = hostname.split(".");
  const suffix = labels.slice(-2).join(".");
  return MULTI_LEVEL_SUFFIXES.has(suffix) ? labels.slice(-3).join(".") : suffix;
}

export function hasVerifiedCorroboration(sources: CitedSource[]): boolean {
  const publishers = new Set<string>();
  const groups = new Set<string>();
  for (const source of sources) {
    if (source.stance !== "supports") continue;
    const hostname = extractDomain(source.url);
    if (!hostname) continue;
    if (isHighTrustDomain(hostname)) return true;
    const publisher = publisherKey(hostname);
    publishers.add(publisher);
    groups.add(source.origin_group || publisher);
  }
  return publishers.size >= 2 && groups.size >= 2;
}
