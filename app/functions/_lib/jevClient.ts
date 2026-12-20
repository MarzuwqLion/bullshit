import { MissingConfigurationError, type PipelineConfig } from "./config";
import type { ProbabilisticScorerPort, RankedEvidence } from "./ports";
import {
  buildJevCheckabilityInstruction,
  buildJevSourceStanceInstruction,
  buildJevSufficiencyInstruction,
  buildJevTruthInstruction,
  JEV_SOURCE_STANCE_CRITERIA,
} from "./prompts";
import { JevChoiceAnswerSchema, JevNoulAnswerSchema, JevResponseSchema } from "./providerSchemas";
import { HttpStatusError, runWithRetries } from "./retry";
import type { JevChoiceResult, JevClaimEvaluation } from "./schemas";

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

// Missing scores are provider failures, not evidence of a false claim.
function score(answer: unknown): number {
  return round4(JevNoulAnswerSchema.parse(answer).noul);
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(n, 0), 1);
}

export function applyTemperatureScaling(prob: number, temperature = 1.0): number {
  const safe = clamp01(prob);
  if (temperature <= 0 || Math.abs(temperature - 1.0) < 1e-9) {
    return round4(safe);
  }
  const clamped = Math.min(Math.max(safe, 1e-6), 1 - 1e-6);
  const logit = Math.log(clamped / (1 - clamped));
  const scaled = 1 / (1 + Math.exp(-(logit / temperature)));
  return round4(clamp01(scaled));
}

export class JevClient implements ProbabilisticScorerPort {
  constructor(private readonly config: PipelineConfig) {}

  async query(state: unknown, questions: Record<string, Record<string, unknown>>): Promise<Record<string, unknown>> {
    if (!this.config.typesafeApiKey) {
      throw new MissingConfigurationError("TYPESAFE_API_KEY is required to call TypeSafe Jev.");
    }

    const url = `${this.config.typesafeApiBaseUrl}/systemone`;
    const body = JSON.stringify({
      model: this.config.jevModel,
      state,
      questions,
    });

    return runWithRetries(
      async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.config.jevTimeoutMs);
        try {
          const response = await fetch(url, {
            method: "POST",
            redirect: "manual",
            headers: {
              Authorization: `Bearer ${this.config.typesafeApiKey}`,
              "Content-Type": "application/json",
            },
            body,
            signal: controller.signal,
          });
          if (!response.ok) {
            const detail = await response.text().catch(() => "");
            throw new HttpStatusError(
              response.status,
              `TypeSafe Jev request failed (${response.status}): ${detail.slice(0, 300)}`,
            );
          }
          return JevResponseSchema.parse(await response.json()).answers;
        } finally {
          clearTimeout(timer);
        }
      },
      this.config.providerMaxRetries,
      this.config.providerRetryBaseDelayMs,
    );
  }

  async scoreCheckability(claims: string[]): Promise<Record<number, number>> {
    if (claims.length === 0) return {};

    const state = {
      candidate_claims: claims.map((statement, index) => ({ index, statement })),
    };
    const questions: Record<string, Record<string, unknown>> = {};
    for (let idx = 0; idx < claims.length; idx += 1) {
      questions[`checkable_${idx}`] = {
        type: "noul",
        instructions: buildJevCheckabilityInstruction(idx),
      };
    }

    const answers = await this.query(state, questions);
    const results: Record<number, number> = {};
    for (let idx = 0; idx < claims.length; idx += 1) {
      const raw = score(answers[`checkable_${idx}`]);
      results[idx] = applyTemperatureScaling(raw, this.config.jevTemperature);
    }
    return results;
  }

  async evaluateClaim(claimText: string, evidence: RankedEvidence[], asOfDate: string): Promise<JevClaimEvaluation> {
    if (evidence.length === 0) {
      return {
        evidence_sufficiency: 0,
        claim_truth: 0,
        raw_evidence_sufficiency: 0,
        raw_claim_truth: 0,
        source_stances: {},
      };
    }

    const state = {
      as_of_date: asOfDate,
      claim: claimText,
      sources: evidence.map((item, index) => ({
        index,
        title: item.title,
        domain: item.domain,
        url: item.url,
        published_date: item.published_date ?? null,
        tier: item.tier ?? "unknown",
        origin_group: item.origin_group,
        attribution: item.attribution,
        primary_candidate: item.primary_candidate,
        related_urls: item.related_urls,
        snippet: item.snippet,
      })),
    };

    const questions: Record<string, Record<string, unknown>> = {
      evidence_sufficient: {
        type: "noul",
        instructions: buildJevSufficiencyInstruction(asOfDate),
      },
      claim_truth: {
        type: "noul",
        instructions: buildJevTruthInstruction(asOfDate),
      },
    };

    for (let idx = 0; idx < evidence.length; idx += 1) {
      questions[`source_${idx}_stance`] = {
        type: "choice",
        instructions: buildJevSourceStanceInstruction(idx),
        criteria: JEV_SOURCE_STANCE_CRITERIA,
      };
    }

    const answers = await this.query(state, questions);

    const rawSufficiency = score(answers.evidence_sufficient);
    const rawTruth = score(answers.claim_truth);

    const sourceStances: Record<number, JevChoiceResult> = {};
    for (let idx = 0; idx < evidence.length; idx += 1) {
      const { choice, confidence, probabilities } = JevChoiceAnswerSchema.parse(answers[`source_${idx}_stance`]);
      sourceStances[idx] = {
        choice,
        probabilities,
        confidence: round4(clamp01(confidence ?? probabilities[choice] ?? 0)),
      };
    }

    return {
      evidence_sufficiency: applyTemperatureScaling(rawSufficiency, this.config.jevTemperature),
      claim_truth: applyTemperatureScaling(rawTruth, this.config.jevTemperature),
      raw_evidence_sufficiency: rawSufficiency,
      raw_claim_truth: rawTruth,
      source_stances: sourceStances,
    };
  }
}
