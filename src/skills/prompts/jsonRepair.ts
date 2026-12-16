import { z } from "zod";
import type { LLMClient } from "../../llm/LLMClient.js";
import { LLMClientError } from "../../llm/errors.js";
import { FindingSchema } from "../../schemas/findings.js";
import { ReviewSummarySchema } from "../../schemas/reports.js";
import type { LLMRequest } from "../../schemas/llm.js";
import { buildBaseSystemPrompt, PROMPT_VERSION } from "./base.js";
import type { BuiltPrompt } from "./combinedReview.js";

export const ReviewResultSchema = z.object({
  summary: ReviewSummarySchema,
  findings: z.array(FindingSchema).default([])
});
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

export interface ParseOrRepairOptions {
  maxRepairAttempts?: number;
  logError?: (message: string) => void;
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

const REPAIR_SYSTEM_PROMPT = [
  "You are a JSON repair assistant.",
  "Return only valid JSON.",
  "Do not add new information.",
  "Do not remove meaningful fields unless required to make the JSON valid."
].join("\n");

const REVIEW_SCHEMA_TEXT = `{
  "summary": {
    "risk_level": "low|medium|high|critical",
    "text": "string",
    "changed_areas": ["string"],
    "review_focus": ["string"],
    "test_observations": ["string"]
  },
  "findings": [
    {
      "file": "string",
      "line": 123,
      "severity": "low|medium|high|critical",
      "category": "bug|security|test|quality|performance|docs",
      "title": "string",
      "message": "string",
      "suggestion": "string",
      "confidence": 0.85
    }
  ]
}`;

/** Extract the first JSON object candidate from model text (Prompt Contracts 11.2). */
export function extractJsonObject(text: string): string | null {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/, "")
    .replace(/\s*```$/, "")
    .trim();

  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");

  if (start === -1 || end === -1 || end <= start) {
    return null;
  }

  return cleaned.slice(start, end + 1);
}

/** Build the repair prompt for a malformed model response (Prompt Contracts 11.3). */
export function buildRepairPrompt(rawResponse: string): BuiltPrompt {
  return {
    system: REPAIR_SYSTEM_PROMPT,
    user: `Fix this response so it is valid JSON matching this schema.

Schema:
${REVIEW_SCHEMA_TEXT}

Invalid response:
${rawResponse}`
  };
}

/** Fallback result used when the model response cannot be repaired. */
export function fallbackReviewResult(): ReviewResult {
  return {
    summary: {
      risk_level: "low",
      text: "OpenReviewBot could not parse the model response.",
      changed_areas: [],
      review_focus: [],
      test_observations: []
    },
    findings: []
  };
}

function tryParse(text: string): ReviewResult | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const result = ReviewResultSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function parseCandidate(text: string): ReviewResult | null {
  const direct = tryParse(text.trim());
  if (direct !== null) {
    return direct;
  }
  const extracted = extractJsonObject(text);
  return extracted === null ? null : tryParse(extracted);
}

/**
 * Parse a review response. Try direct JSON first, then local extraction, then
 * repair prompt attempts, and finally fall back to an empty result.
 */
export async function parseOrRepairReviewResponse(
  response: string,
  llm: LLMClient,
  options: ParseOrRepairOptions = {}
): Promise<ReviewResult> {
  const parsed = parseCandidate(response);
  if (parsed !== null) {
    return parsed;
  }

  const maxAttempts = Math.max(0, options.maxRepairAttempts ?? 1);
  const logError = options.logError ?? ((message: string) => console.error(message));
  const defaults = llm.defaults ?? { model: "unknown", temperature: 0, max_tokens: 4096 };
  let raw = response;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const prompt = buildRepairPrompt(raw);
    const request: LLMRequest = {
      model: options.model ?? defaults.model,
      temperature: options.temperature ?? defaults.temperature,
      max_tokens: options.maxTokens ?? defaults.max_tokens,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user }
      ],
      response_format: { type: "json_object" }
    };

    try {
      const repairResponse = await llm.chat(request);
      raw = repairResponse.content;
      const repaired = parseCandidate(raw);
      if (repaired !== null) {
        return repaired;
      }
    } catch (error) {
      const message =
        error instanceof LLMClientError
          ? `${error.detail.code}: ${error.detail.message}`
          : error instanceof Error
            ? error.message
            : String(error);
      logError(`JSON repair attempt ${attempt + 1} failed: ${message}`);
    }
  }

  logError("OpenReviewBot could not parse the model response. Using an empty review result.");
  return fallbackReviewResult();
}

export { buildBaseSystemPrompt, PROMPT_VERSION };
