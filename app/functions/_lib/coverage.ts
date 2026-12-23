// Which statements in the submitted text did claim extraction leave out? The atomizer is a
// model and can silently drop a sentence, so code compares the text with the claims it
// returned (ADR-008). This only finds candidates: the checkability scorer decides which of
// them are factual, and none of this enters a claim's score.

export interface ExtractedClaim {
  text: string;
  // The passage the atomizer says the claim came from. It may be empty or inexact.
  quote: string;
}

// Shorter fragments are greetings, labels or the pieces an abbreviation was split into.
const MIN_WORDS = 4;
// A statement counts as extracted when this share of its content words is in one claim.
const COVERED_SHARE = 0.6;
const MAX_STATEMENT_CHARS = 300;
// Bounds what one check adds to the checkability call.
export const MAX_LOOSE_STATEMENTS = 12;

interface Span {
  start: number;
  end: number;
}

// A statement ends at a line break, or at closing punctuation followed by a space and then
// anything but a lowercase letter, so "e.g. this" and "the U.S. economy" stay whole.
function statements(text: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  for (const match of text.matchAll(/\n|[.!?…。！？]+["'”’)\]]*(?=\s+(?![\s\p{Ll}])|$)/gu)) {
    const stop = match[0] === "\n" ? match.index : match.index + match[0].length;
    if (stop > start) spans.push({ start, end: stop });
    start = match.index + match[0].length;
  }
  if (start < text.length) spans.push({ start, end: text.length });
  return spans;
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

// Words that carry a statement's subject: anything with a digit, or four or more letters.
function contentWords(text: string): Set<string> {
  return new Set(words(text).filter(word => word.length >= 4 || /\p{N}/u.test(word)));
}

function quoted(text: string, span: Span, quote: string): boolean {
  if (!quote.trim()) return false;
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const shared = text.slice(Math.max(at, span.start), Math.min(at + quote.length, span.end));
    if (at < span.end && at + quote.length > span.start && contentWords(shared).size > 0) return true;
  }
  return false;
}

/**
 * Statements of the text that no extracted claim accounts for, in order. A statement is
 * accounted for when a claim's quote overlaps it or a claim repeats most of its content words.
 * Questions and short fragments are never returned.
 */
export function looseStatements(text: string, claims: ExtractedClaim[]): string[] {
  const claimWords = claims.map(claim => contentWords(claim.text));
  const loose = new Set<string>();
  for (const span of statements(text)) {
    const statement = text.slice(span.start, span.end).trim();
    if (statement.endsWith("?") || words(statement).length < MIN_WORDS) continue;
    const content = [...contentWords(statement)];
    if (content.length === 0) continue;
    const extracted =
      claims.some(claim => quoted(text, span, claim.quote)) ||
      claimWords.some(known => content.filter(word => known.has(word)).length / content.length >= COVERED_SHARE);
    if (!extracted) loose.add(statement.slice(0, MAX_STATEMENT_CHARS));
    if (loose.size >= MAX_LOOSE_STATEMENTS) break;
  }
  return [...loose];
}
