import type { PipelineConfig } from "./config";
import type { ProbabilisticScorerPort } from "./ports";
import {
  JEV_SOURCE_STANCE_CRITERIA,
  buildJevCheckabilityInstruction,
  buildJevSourceStanceInstruction,
  buildJevSufficiencyInstruction,
  buildJevTruthInstruction,
} from "./prompts";
import { HttpStatusError, runWithRetries } from "./retry";
import type { EvidenceItem, JevChoiceResult, JevClaimEvaluation } from "./schemas";

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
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

interface JevRawAnswer {
  type?: string;
  noul?: number;
  choice?: string;
  confidence?: number;
  probabilities?: Record<string, number>;
}

export class JevClient implements ProbabilisticScorerPort {
  constructor(private readonly config: PipelineConfig) {}

  async query(
    state: unknown,
    questions: Record<string, Record<string, unknown>>
  ): Promise<Record<string, JevRawAnswer>> {
    if (!this.config.typesafeApiKey) {
      throw new Error("TYPESAFE_API_KEY is required to call TypeSafe Jev.");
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
              `TypeSafe Jev request failed (${response.status}): ${detail.slice(0, 300)}`
            );
          }
          const data = (await response.json()) as { answers?: Record<string, JevRawAnswer> };
          return data.answers ?? {};
        } finally {
          clearTimeout(timer);
        }
      },
      this.config.providerMaxRetries,
      this.config.providerRetryBaseDelayMs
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
      const raw = Number(answers[`checkable_${idx}`]?.noul ?? 0.5);
      results[idx] = applyTemperatureScaling(raw, this.config.jevTemperature);
    }
    return results;
  }

  async evaluateClaim(
    claimText: string,
    evidence: EvidenceItem[],
    asOfDate: string
  ): Promise<JevClaimEvaluation> {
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

    const rawSufficiency = round4(clamp01(Number(answers.evidence_sufficient?.noul ?? 0)));
    const rawTruth = round4(clamp01(Number(answers.claim_truth?.noul ?? 0)));

    const sourceStances: Record<number, JevChoiceResult> = {};
    for (let idx = 0; idx < evidence.length; idx += 1) {
      const ans = answers[`source_${idx}_stance`];
      const choice = String(ans?.choice ?? "irrelevant").toLowerCase();
      const probs: Record<string, number> = {};
      if (ans?.probabilities) {
        for (const [k, v] of Object.entries(ans.probabilities)) {
          probs[k.toLowerCase()] = Number(v);
        }
      }
      const confidence = round4(
        clamp01(Number(ans?.confidence ?? probs[choice] ?? 0))
      );
      sourceStances[idx] = { choice, probabilities: probs, confidence };
    }

    return {
      evidence_sufficiency: applyTemperatureScaling(
        rawSufficiency,
        this.config.jevTemperature
      ),
      claim_truth: applyTemperatureScaling(rawTruth, this.config.jevTemperature),
      raw_evidence_sufficiency: rawSufficiency,
      raw_claim_truth: rawTruth,
      source_stances: sourceStances,
    };
  }
}
