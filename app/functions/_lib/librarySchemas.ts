import { z } from "zod";
import { extractDomain, hasVerifiedCorroboration, isBlockedDomain } from "./domainPolicy";
import { CitedSourceSchema, SourceStanceSchema, type VerdictTier, VerdictTierSchema } from "./schemas";

// One row of GET /api/claims.
export interface ClaimSummary {
  id: string;
  text: string;
  tier: VerdictTier;
  as_of_date: string;
}

// A conservative single public sentence, not a transcript, attachment or URL.
// This is a prefilter; only a person can assess contextual privacy and consent.
export const publicText = z
  .string()
  .max(720)
  .transform(text => text.normalize("NFKC").replace(/ +/g, " ").trim())
  .pipe(
    z
      .string()
      .min(8)
      .max(360)
      .regex(/^[\p{L}\p{M}\p{N} .,?!'’"“”():;%&–—-]+$/u)
      .regex(/\p{L}.* \S/u)
      .refine(text => !/https?:|www\.|\bdata:|[\p{L}\p{N}]\.\p{L}{2,}\b|(?:\p{Nd}[\s().-]*){7}|\S{65}/iu.test(text)),
  );

export const contribution = z.object({ text: publicText, consent: z.literal(true) }).strict();
export const claimId = z.string().uuid();
const date = z.string().date();
const label = z.string().trim().min(1).max(180);
const webUrl = z
  .string()
  .max(2048)
  .url()
  .refine(value => {
    if (!/^https?:\/\/[^\s\\]+$/i.test(value)) return false;
    try {
      const url = new URL(value);
      return !url.username && !url.password && url.hostname.includes(".");
    } catch {
      return false;
    }
  });

export const scopeSchema = z
  .object({
    entities: z.array(label).max(12),
    geography: label,
    from: date.nullable(),
    to: date.nullable(),
  })
  .strict()
  .refine(s => !s.from || !s.to || s.from <= s.to);

export const variantsSchema = z.array(publicText).max(12);
export const relationsSchema = z
  .array(
    z
      .object({
        id: claimId,
        kind: z.enum(["variant_of", "originated_from", "contradicts", "related_to", "updates"]),
      })
      .strict(),
  )
  .max(12);
export const originsSchema = z
  .array(
    z
      .object({
        title: label,
        url: webUrl,
        observed_on: date,
      })
      .strict(),
  )
  .max(12);

export const sourcesSchema = z
  .array(
    z
      .object({
        title: label,
        url: webUrl.refine(url => !isBlockedDomain(extractDomain(url))),
        stance: SourceStanceSchema,
        published_date: date.nullable(),
        origin_group: label.optional(),
        attribution: label.optional(),
        related_urls: z.array(webUrl).max(11).default([]),
      })
      .strict(),
  )
  .max(12)
  .refine(
    sources =>
      new Set(sources.map(s => s.url)).size === sources.length &&
      sources.every(s => s.related_urls.every(url => url !== s.url && sources.some(t => t.url === url))),
  );

export const reviewSchema = z
  .object({
    approved_for_publication: z.literal(true),
    archive_permitted: z.boolean().default(false),
    id: claimId,
    version: z.number().int().positive(),
    text: publicText,
    scope: scopeSchema,
    variants: variantsSchema.default([]),
    relations: relationsSchema.default([]),
    origins: originsSchema.default([]),
    as_of_date: date,
    expires_on: date,
    tier: VerdictTierSchema,
    reasoning: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .refine(text => !/:\/\/|www\./i.test(text)),
    sources: sourcesSchema,
  })
  .strict()
  .refine(review => {
    if (
      review.expires_on <= review.as_of_date ||
      review.origins.some(o => o.observed_on > review.as_of_date) ||
      review.sources.some(s => s.published_date && s.published_date > review.as_of_date)
    )
      return false;
    const stances = new Set(review.sources.map(s => s.stance));
    switch (review.tier) {
      case "UNVERIFIED":
        return true;
      case "VERIFIED":
        return hasVerifiedCorroboration(review.sources.map(s => CitedSourceSchema.parse(s)));
      case "MOSTLY_TRUE":
        return stances.has("supports");
      case "MIXED":
        return stances.has("supports") || stances.has("refutes");
      default:
        return stances.has("refutes");
    }
  }, "Check dates and evidence for the reviewed tier.");
