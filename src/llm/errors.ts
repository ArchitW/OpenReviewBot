import { OpenReviewBotErrorSchema, type OpenReviewBotError } from "../schemas/errors.js";

/** An LLM failure that carries a structured error record. */
export class LLMClientError extends Error {
  readonly detail: OpenReviewBotError;

  constructor(detail: OpenReviewBotError) {
    super(detail.message);
    this.name = "LLMClientError";
    this.detail = detail;
  }
}

export function llmError(
  code: string,
  message: string,
  options: { recoverable?: boolean; details?: Record<string, unknown> } = {}
): LLMClientError {
  const detail = OpenReviewBotErrorSchema.parse({
    code,
    message,
    stage: "llm",
    recoverable: options.recoverable ?? true,
    ...(options.details === undefined ? {} : { details: options.details })
  });

  return new LLMClientError(detail);
}
