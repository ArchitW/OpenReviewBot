import { OpenReviewBotErrorSchema, type OpenReviewBotError } from "../schemas/errors.js";

/** A git host failure that carries a structured error record. */
export class GitProviderError extends Error {
  readonly detail: OpenReviewBotError;

  constructor(detail: OpenReviewBotError) {
    super(detail.message);
    this.name = "GitProviderError";
    this.detail = detail;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStatus(cause: unknown): number | undefined {
  if (isRecord(cause) && typeof cause["status"] === "number") {
    return cause["status"];
  }
  return undefined;
}

function readMessage(cause: unknown): string | undefined {
  if (cause instanceof Error) {
    return cause.message;
  }
  if (isRecord(cause) && typeof cause["message"] === "string") {
    return cause["message"];
  }
  return undefined;
}

/**
 * Build a structured git provider error.
 * Authentication and not-found failures are not recoverable. Network and server
 * failures are recoverable.
 */
export function gitProviderError(
  code: string,
  message: string,
  cause?: unknown
): GitProviderError {
  const status = readStatus(cause);
  const notRecoverable = status === 401 || status === 403 || status === 404;
  const causeMessage = readMessage(cause);
  const fullMessage = causeMessage === undefined ? message : `${message}: ${causeMessage}`;

  const detail = OpenReviewBotErrorSchema.parse({
    code,
    message: fullMessage,
    stage: "git_provider",
    recoverable: !notRecoverable,
    ...(status === undefined ? {} : { details: { status } })
  });

  return new GitProviderError(detail);
}
