import { buildReviewContext } from "../context/buildContext.js";
import { findingFingerprint } from "../findings/fingerprint.js";
import { LLMClientError, type LLMClient } from "../llm/index.js";
import type { LLMRequest, NormalizedLLMResponse } from "../schemas/llm.js";
import type { Severity } from "../schemas/config.js";
import type { SkillInput, SkillResult } from "../schemas/skills.js";
import {
  buildCombinedReviewPrompt,
  getEnabledCategories,
  parseOrRepairReviewResponse
} from "./prompts/index.js";

const SEVERITY_RANK: Record<Severity, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3
};

type Summary = NonNullable<SkillResult["summary"]>;

function fallbackSummary(text: string): Summary {
  return {
    risk_level: "low",
    text,
    changed_areas: [],
    review_focus: [],
    test_observations: []
  };
}

function union(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function mergeSummaries(summaries: Summary[]): Summary {
  if (summaries.length === 0) {
    return fallbackSummary("OpenReviewBot could not complete the model review.");
  }

  let risk: Severity = "low";
  for (const summary of summaries) {
    if (SEVERITY_RANK[summary.risk_level] > SEVERITY_RANK[risk]) {
      risk = summary.risk_level;
    }
  }

  const text = union(summaries.map((summary) => summary.text)).join(" ");
  return {
    risk_level: risk,
    text,
    changed_areas: union(summaries.flatMap((summary) => summary.changed_areas)),
    review_focus: union(summaries.flatMap((summary) => summary.review_focus)),
    test_observations: union(summaries.flatMap((summary) => summary.test_observations))
  };
}

function errorText(error: unknown): string {
  if (error instanceof LLMClientError) {
    return `${error.detail.code}: ${error.detail.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Execute the combined review skill (single LLM call for small PRs, one call
 * per chunk for large PRs) and merge the results.
 */
export async function runCombinedReviewSkill(
  input: SkillInput,
  llm: LLMClient
): Promise<SkillResult> {
  const context = buildReviewContext({
    pr: input.pr,
    reviewableFiles: input.files,
    commentableLines: input.commentableLines,
    config: input.config
  });

  const chunks =
    context.totalFiles === 0 && input.diffText.trim().length > 0
      ? [
          {
            index: 1,
            total: 1,
            diffText: input.diffText,
            commentableLines: input.commentableLines,
            files: input.files
          }
        ]
      : context.chunks;

  const errors: string[] = [];
  const summaries: Summary[] = [];
  const findings: SkillResult["findings"] = [];
  const seenFingerprints = new Set<string>();
  let rawResponse: NormalizedLLMResponse | undefined;

  for (const chunk of chunks) {
    const prompt = buildCombinedReviewPrompt({
      pr: input.pr,
      files: chunk.files,
      commentableLines: chunk.commentableLines,
      diffText: chunk.diffText,
      enabledCategories: getEnabledCategories(input.config.skills),
      ...(context.chunked ? { chunk: { index: chunk.index, total: chunk.total } } : {})
    });

    const request: LLMRequest = {
      model: input.config.llm.model,
      temperature: input.config.llm.temperature,
      max_tokens: input.config.llm.max_tokens,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user }
      ],
      ...(input.config.llm.response_format_json
        ? { response_format: { type: "json_object" } }
        : {})
    };

    try {
      const response = await llm.chat(request);
      rawResponse ??= response;
      const parsed = await parseOrRepairReviewResponse(response.content, llm, {
        maxRepairAttempts: input.config.llm.retries,
        logError: (message) => {
          errors.push(message);
        }
      });

      if (parsed.summary !== undefined) {
        summaries.push(parsed.summary);
      }
      for (const finding of parsed.findings) {
        const withSource = { ...finding, sourceSkill: "combined_review" as const };
        const fingerprint = findingFingerprint(withSource);
        if (seenFingerprints.has(fingerprint)) {
          continue;
        }
        seenFingerprints.add(fingerprint);
        findings.push(withSource);
      }
    } catch (error) {
      errors.push(errorText(error));
    }
  }

  return {
    skill: "combined_review",
    summary: mergeSummaries(summaries),
    findings,
    ...(rawResponse === undefined ? {} : { rawResponse }),
    errors
  };
}

/** The combined review skill descriptor. */
export const combinedReviewSkill = {
  name: "combined_review" as const,
  enabled: true,
  run: runCombinedReviewSkill
};
