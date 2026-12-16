import type { InlineCommentFailure } from "../publisher/publishReview.js";
import {
  OpenReviewBotErrorSchema,
  type ErrorStage,
  type OpenReviewBotError
} from "../schemas/errors.js";
import type { ReviewSummary } from "../schemas/reports.js";

export interface ErrorFallback {
  stage: ErrorStage;
  code: string;
  recoverable?: boolean;
  details?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (isRecord(error) && typeof error["message"] === "string") {
    return error["message"];
  }
  return String(error);
}

function extractStructuredDetail(error: unknown): OpenReviewBotError | undefined {
  if (!isRecord(error) || !("detail" in error)) {
    return undefined;
  }
  const parsed = OpenReviewBotErrorSchema.safeParse(error["detail"]);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Convert any thrown value into an OpenReviewBotErrorSchema record.
 * Errors from LLMClientError and GitProviderError keep their structured detail.
 */
export function toStructuredError(error: unknown, fallback: ErrorFallback): OpenReviewBotError {
  const existing = extractStructuredDetail(error);
  if (existing !== undefined) {
    return existing;
  }

  return OpenReviewBotErrorSchema.parse({
    code: fallback.code,
    message: errorMessage(error),
    stage: fallback.stage,
    recoverable: fallback.recoverable ?? true,
    ...(fallback.details === undefined ? {} : { details: fallback.details })
  });
}

/** Store an error in the report as a readable string. */
export function formatError(error: OpenReviewBotError): string {
  const details =
    error.details !== undefined && Object.keys(error.details).length > 0
      ? ` ${JSON.stringify(error.details)}`
      : "";
  return `[${error.stage}] ${error.code}: ${error.message}${details}`;
}

/** Convert and append an error to a report error list. */
export function recordError(
  errors: string[],
  error: unknown,
  fallback: ErrorFallback
): OpenReviewBotError {
  const structured = toStructuredError(error, fallback);
  errors.push(formatError(structured));
  return structured;
}

/** Convert string errors returned by a skill into structured error records. */
export function errorsFromSkillMessages(messages: string[]): OpenReviewBotError[] {
  return messages.map((message) => {
    const llmCode = /^(LLM_[A-Z0-9_]+):\s*(.*)$/.exec(message);
    if (llmCode !== null) {
      return OpenReviewBotErrorSchema.parse({
        code: llmCode[1] ?? "LLM_ERROR",
        message: llmCode[2] ?? message,
        stage: "llm",
        recoverable: true
      });
    }
    const parseFailure = /parse|json/i.test(message);
    return OpenReviewBotErrorSchema.parse({
      code: parseFailure ? "LLM_INVALID_JSON" : "SKILL_EXECUTION_FAILED",
      message,
      stage: parseFailure ? "llm" : "skill",
      recoverable: true
    });
  });
}

/** Convert inline comment publish failures into structured error records. */
export function recordInlineFailures(
  errors: string[],
  failures: InlineCommentFailure[]
): OpenReviewBotError[] {
  return failures.map((failure) => {
    const location = {
      findingId: failure.finding.id,
      file: failure.finding.file,
      line: failure.finding.line
    };
    const structured = toStructuredError(failure.error, {
      stage: "publishing",
      code: "GITHUB_INLINE_POST_FAILED",
      recoverable: true,
      details: location
    });
    const withLocation = OpenReviewBotErrorSchema.parse({
      ...structured,
      details: { ...structured.details, ...location }
    });
    errors.push(formatError(withLocation));
    return withLocation;
  });
}

/** Build the neutral summary used when the LLM review could not complete. */
export function failedReviewSummary(reason: string): ReviewSummary {
  return {
    risk_level: "low",
    text: reason,
    changed_areas: [],
    review_focus: [],
    test_observations: []
  };
}

/** Return true when any recorded error came from the LLM stage. */
export function hasLlmFailure(errors: OpenReviewBotError[]): boolean {
  return errors.some((error) => error.stage === "llm");
}
