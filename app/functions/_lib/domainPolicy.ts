import type { CitedSource, SourceStance, SourceTier } from "./schemas";

// Source policy (ADR-007). Code decides who is speaking; the scorer only reads what they say.
// Each list matches a domain and its subdomains. Review changes here like changes to a prompt.

/**
 * Never retrieved or cited: satire, social posts, homework answers and machine-written answer pages.
 * Sent to Tavily as exclude_domains (limit 150) and enforced again after retrieval.
 */
export const BLOCKED_DOMAINS: readonly string[] = [
  // Satire and parody
  "theonion.com",
  "babylonbee.com",
  "clickhole.com",
  "duffelblog.com",
  "worldnewsdailyreport.com",
  "thebeaverton.com",
  "waterfordwhispersnews.com",
  "empirenews.net",
  "nationalreport.net",
  // Social platforms and forums
  "reddit.com",
  "quora.com",
  "tiktok.com",
  "4chan.org",
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "threads.net",
  "threads.com",
  "pinterest.com",
  "snapchat.com",
  "tumblr.com",
  "vk.com",
  "t.me",
  "truthsocial.com",
  "gab.com",
  "9gag.com",
  // Homework and question-and-answer sites
  "brainly.com",
  "brainly.in",
  "brainly.ph",
  "answers.com",
  "answers.yahoo.com",
  "ask.com",
  "chegg.com",
  "coursehero.com",
  "studocu.com",
  "quizlet.com",
  "numerade.com",
  "bartleby.com",
  "socratic.org",
  "gauthmath.com",
  "doubtnut.com",
  "toppr.com",
  "askfilo.com",
  "cliffsnotes.com",
  "homework.study.com",
  "transtutors.com",
  // AI answer engines and machine-written reference pages
  "perplexity.ai",
  "chatgpt.com",
  "chat.openai.com",
  "claude.ai",
  "gemini.google.com",
  "copilot.microsoft.com",
  "grok.com",
  "grokipedia.com",
  "you.com",
  "phind.com",
  "poe.com",
  "character.ai",
];

/**
 * Self-published platforms. Their pages can be shown as background, but never count as
 * direct evidence for a verdict or as corroboration.
 */
const LOW_TIER_DOMAINS: readonly string[] = [
  "medium.com",
  "substack.com",
  "blogspot.com",
  "wordpress.com",
  "wixsite.com",
  "weebly.com",
  "livejournal.com",
  "hubpages.com",
  "vocal.media",
  "steemit.com",
  "telegra.ph",
  "notion.site",
  "sites.google.com",
  "fandom.com",
  "wikia.com",
  "wikihow.com",
  "youtube.com",
  "youtu.be",
  "linkedin.com",
  "slideshare.net",
  "scribd.com",
  "studylib.net",
  "prezi.com",
  "quizizz.com",
  "newsbreak.com",
];

/**
 * Wire services, dedicated fact-checkers, edited encyclopedias, leading journals and named
 * official bodies. One directly matching reference source can corroborate a rating on its own.
 */
const REFERENCE_DOMAINS: readonly string[] = [
  // Wire services and public broadcasters of record
  "reuters.com",
  "apnews.com",
  "afp.com",
  "bbc.com",
  "bbc.co.uk",
  // Fact-checkers
  "snopes.com",
  "politifact.com",
  "factcheck.org",
  "fullfact.org",
  // Encyclopedias and documentation
  "britannica.com",
  "docs.python.org",
  // Journals and scientific academies
  "nature.com",
  "science.org",
  "nejm.org",
  "thelancet.com",
  "pnas.org",
  "cell.com",
  "bmj.com",
  "jamanetwork.com",
  "royalsociety.org",
  "nationalacademies.org",
  // International bodies
  "who.int",
  "un.org",
  "worldbank.org",
  "imf.org",
  "oecd.org",
  "europa.eu",
  "esa.int",
  "iaea.org",
  // National agencies and records
  "nasa.gov",
  "cdc.gov",
  "nih.gov",
  "noaa.gov",
  "usgs.gov",
  "census.gov",
  "bls.gov",
  "fda.gov",
  "sec.gov",
  "epa.gov",
  "nist.gov",
  "loc.gov",
  "archives.gov",
  "congress.gov",
  "federalreserve.gov",
  "nps.gov",
  "si.edu",
  "ons.gov.uk",
  "nhs.uk",
  // National statistics offices: the record for a country's own population and economic counts
  "statcan.gc.ca",
  "abs.gov.au",
  "stats.govt.nz",
  "nisra.gov.uk",
  "nrscotland.gov.uk",
  "cso.ie",
  "destatis.de",
  "insee.fr",
  "istat.it",
  "ine.es",
  "ine.pt",
  "cbs.nl",
  "statbel.fgov.be",
  "bfs.admin.ch",
  "statistik.at",
  "scb.se",
  "ssb.no",
  "dst.dk",
  "stat.fi",
  "statice.is",
  "hagstova.fo",
  "stat.gl",
  "stat.ee",
  "stat.gov.pl",
  "czso.cz",
  "ksh.hu",
  "stat.go.jp",
  "kostat.go.kr",
  "stats.gov.cn",
  "mospi.gov.in",
  "singstat.gov.sg",
  "ibge.gov.br",
  "inegi.org.mx",
  "indec.gob.ar",
  "statssa.gov.za",
  // Official record-keepers for sport, prizes and markets
  "fifa.com",
  "uefa.com",
  "olympics.com",
  "mlb.com",
  "nba.com",
  "nfl.com",
  "nhl.com",
  "nobelprize.org",
  "nasdaq.com",
  "nyse.com",
];

/**
 * Large newsrooms and edited reference publishers. Two of them from different origin groups
 * corroborate a rating; one alone does not.
 */
const ESTABLISHED_DOMAINS: readonly string[] = [
  // News
  "nytimes.com",
  "washingtonpost.com",
  "wsj.com",
  "usatoday.com",
  "latimes.com",
  "npr.org",
  "pbs.org",
  "cnn.com",
  "foxnews.com",
  "nbcnews.com",
  "abcnews.go.com",
  "abcnews.com",
  "cbsnews.com",
  "bloomberg.com",
  "cnbc.com",
  "ft.com",
  "economist.com",
  "marketwatch.com",
  "barrons.com",
  "fortune.com",
  "time.com",
  "theatlantic.com",
  "newyorker.com",
  "politico.com",
  "axios.com",
  "thehill.com",
  "propublica.org",
  "theguardian.com",
  "telegraph.co.uk",
  "thetimes.com",
  "thetimes.co.uk",
  "independent.co.uk",
  "sky.com",
  "aljazeera.com",
  "dw.com",
  "france24.com",
  "lemonde.fr",
  "spiegel.de",
  "elpais.com",
  "cbc.ca",
  "theglobeandmail.com",
  "abc.net.au",
  "smh.com.au",
  "nhk.or.jp",
  "japantimes.co.jp",
  "thehindu.com",
  "scmp.com",
  "straitstimes.com",
  // Sport, technology and business desks
  "espn.com",
  "theathletic.com",
  "skysports.com",
  "techcrunch.com",
  "theverge.com",
  "arstechnica.com",
  "wired.com",
  "investopedia.com",
  // Science, history and reference
  "wikipedia.org",
  "scientificamerican.com",
  "nationalgeographic.com",
  "smithsonianmag.com",
  "newscientist.com",
  "sciencenews.org",
  "livescience.com",
  "space.com",
  "history.com",
  "merriam-webster.com",
  "mayoclinic.org",
  "clevelandclinic.org",
  "hopkinsmedicine.org",
];

// An institutional suffix says who registered the name, not who wrote the page: student
// pages and compromised subdomains share it. It earns the established tier, never reference.
// Covers .gov, .edu, .mil and .int, and country forms such as gov.uk, ac.uk, edu.au and gouv.fr.
const INSTITUTIONAL = /(^|\.)(gov|edu|mil|int)$|(^|\.)(gov|govt|gouv|gob|edu|ac|mil)\.[a-z]{2}$/;
// Government namespaces that follow no such pattern. They are named one by one because a
// general rule such as "go." plus a country code would also match names anyone can register.
const INSTITUTIONAL_DOMAINS: readonly string[] = [
  "gc.ca",
  "canada.ca",
  "admin.ch",
  "gv.at",
  "bund.de",
  "go.jp",
  "go.kr",
  "go.id",
  "go.th",
  "go.ke",
  "gov.scot",
  "gov.wales",
];

/** Sent to Tavily as preferred domains, so strong publishers surface without hiding the rest of the web. */
export const PREFERRED_DOMAINS: readonly string[] = [...REFERENCE_DOMAINS, ...ESTABLISHED_DOMAINS];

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

const blocked = new Set(BLOCKED_DOMAINS);
const low = new Set(LOW_TIER_DOMAINS);
const reference = new Set(REFERENCE_DOMAINS);
const established = new Set(ESTABLISHED_DOMAINS);
const institutional = new Set(INSTITUTIONAL_DOMAINS);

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

// True when the domain or one of its parent domains is on the list.
function listed(domain: string, list: ReadonlySet<string>): boolean {
  const labels = domain.split(".");
  for (let i = 0; i < labels.length - 1; i += 1) {
    if (list.has(labels.slice(i).join("."))) return true;
  }
  return false;
}

export function isBlockedDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  return !!norm && listed(norm, blocked);
}

export function sourceTier(domain: string): SourceTier {
  const norm = normalizeDomain(domain);
  if (!norm) return "unknown";
  if (listed(norm, low)) return "low";
  if (listed(norm, reference)) return "reference";
  const official = INSTITUTIONAL.test(norm) || listed(norm, institutional);
  return listed(norm, established) || official ? "established" : "unknown";
}

export function publisherKey(hostname: string): string {
  const labels = hostname.split(".");
  const suffix = labels.slice(-2).join(".");
  return MULTI_LEVEL_SUFFIXES.has(suffix) ? labels.slice(-3).join(".") : suffix;
}

// Tiers are derived from the URL every time, never from a stored field.
export function tierOf(source: Pick<CitedSource, "url">): SourceTier {
  return sourceTier(extractDomain(source.url));
}

/**
 * A rating is corroborated by one reference source with the matching stance, or by established
 * publishers from two distinct estimated origin groups. Unknown and low tiers never corroborate.
 */
export function hasCorroboration(sources: CitedSource[], stance: Exclude<SourceStance, "context">): boolean {
  const publishers = new Set<string>();
  const groups = new Set<string>();
  for (const source of sources) {
    if (source.stance !== stance) continue;
    const hostname = extractDomain(source.url);
    if (!hostname) continue;
    const tier = sourceTier(hostname);
    if (tier === "reference") return true;
    if (tier !== "established") continue;
    const publisher = publisherKey(hostname);
    publishers.add(publisher);
    groups.add(source.origin_group || publisher);
  }
  return publishers.size >= 2 && groups.size >= 2;
}

export function hasVerifiedCorroboration(sources: CitedSource[]): boolean {
  return hasCorroboration(sources, "supports");
}
