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

export function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^www\./, "");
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
  return BLOCKED_DOMAINS.some(
    (blocked) => norm === blocked || norm.endsWith(`.${blocked}`)
  );
}

export function isHighTrustDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  if (!norm) return false;
  if (HIGH_TRUST_TLD_SUFFIXES.some((suffix) => norm.endsWith(suffix))) {
    return true;
  }
  for (const trusted of HIGH_TRUST_DOMAINS) {
    if (norm === trusted || norm.endsWith(`.${trusted}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Corroboration check (anti-catastrophe guardrail):
 * A claim can only earn VERIFIED (80+) if backed by >= 2 distinct domains
 * OR at least 1 high-trust primary/gov/edu/wire/fact-check domain.
 */
export function hasVerifiedCorroboration(sources: CitedSource[]): boolean {
  const supportingOrContext = sources.filter(
    (s) => s.stance === "supports" || s.stance === "context"
  );
  if (supportingOrContext.some((s) => isHighTrustDomain(s.domain))) {
    return true;
  }
  const uniqueDomains = new Set(
    supportingOrContext.map((s) => normalizeDomain(s.domain)).filter(Boolean)
  );
  return uniqueDomains.size >= 2;
}
