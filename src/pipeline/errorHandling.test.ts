import { describe, expect, it } from "vitest";
import { LLMClientError } from "../llm/errors.js";
import { gitProviderError } from "../git/errors.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import {
  errorsFromSkillMessages,
  failedReviewSummary,
  formatError,
  hasLlmFailure,
  recordError,
  recordInlineFailures,
  toStructuredError
} from "./errorHandling.js";

const FINDING: ValidatedFinding = {
  id: "orb_001",
  file: "src/auth/reset.ts",
  line: 42,
  severity: "high",
  category: "security",
  title: "Token expiry is not checked",
  message: "The expiry is not validated.",
  suggestion: "Check expiry.",
  confidence: 0.91,
  sourceSkill: "combined_review",
  valid: true,
  validationErrors: [],
  publishable: true
};

describe("toStructuredError", () => {
  it("preserves structured LLM error details", () => {
    const error = new LLMClientError({
      code: "LLM_TIMEOUT",
      message: "The LLM request timed out.",
      stage: "llm",
      recoverable: true
    });

    const structured = toStructuredError(error, { stage: "skill", code: "FALLBACK" });

    expect(structured.code).toBe("LLM_TIMEOUT");
    expect(structured.stage).toBe("llm");
    expect(structured.message).toBe("The LLM request timed out.");
  });

  it("preserves structured git provider error details", () => {
    const error = gitProviderError(
      "GITHUB_INLINE_POST_FAILED",
      "Cannot post a review comment",
      { status: 500, message: "server error" }
    );

    const structured = toStructuredError(error, { stage: "report", code: "FALLBACK" });

    expect(structured.stage).toBe("git_provider");
    expect(structured.details).toEqual({ status: 500 });
    expect(structured.message).toContain("server error");
  });

  it("converts a plain Error using the fallback", () => {
    const structured = toStructuredError(new Error("Config validation failed: llm.model"), {
      stage: "config",
      code: "CONFIG_INVALID",
      recoverable: false
    });

    expect(structured).toMatchObject({
      code: "CONFIG_INVALID",
      message: "Config validation failed: llm.model",
      stage: "config",
      recoverable: false
    });
  });

  it("converts a non-Error thrown value", () => {
    const structured = toStructuredError("network down", {
      stage: "llm",
      code: "LLM_NETWORK_ERROR",
      details: { attempt: 2 }
    });

    expect(structured.message).toBe("network down");
    expect(structured.details).toEqual({ attempt: 2 });
  });
});

describe("recordError and formatError", () => {
  it("formats and appends an error to the report list", () => {
    const errors: string[] = [];

    const structured = recordError(errors, new Error("bad config"), {
      stage: "config",
      code: "CONFIG_INVALID",
      recoverable: false
    });

    expect(structured.recoverable).toBe(false);
    expect(errors).toEqual(["[config] CONFIG_INVALID: bad config"]);
    expect(formatError(structured)).toBe("[config] CONFIG_INVALID: bad config");
  });
});

describe("failure mode error conversion", () => {
  it("maps an LLM timeout to a structured LLM error", () => {
    const errors: string[] = [];
    const error = new LLMClientError({
      code: "LLM_TIMEOUT",
      message: "The LLM request timed out after 120 seconds.",
      stage: "llm",
      recoverable: true
    });

    const recorded = recordError(errors, error, {
      stage: "skill",
      code: "SKILL_EXECUTION_FAILED"
    });

    expect(recorded.code).toBe("LLM_TIMEOUT");
    expect(recorded.recoverable).toBe(true);
    expect(hasLlmFailure([recorded])).toBe(true);
    expect(errors[0]).toContain("LLM_TIMEOUT");
  });

  it("maps an invalid JSON skill message to an LLM parse error", () => {
    const records = errorsFromSkillMessages([
      "OpenReviewBot could not parse the model response. Using an empty review result."
    ]);

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      code: "LLM_INVALID_JSON",
      stage: "llm",
      recoverable: true
    });
    expect(hasLlmFailure(records)).toBe(true);
  });

  it("maps a non-parse skill message to a skill error", () => {
    const records = errorsFromSkillMessages(["connection refused"]);

    expect(records[0]).toMatchObject({
      code: "SKILL_EXECUTION_FAILED",
      stage: "skill"
    });
    expect(hasLlmFailure(records)).toBe(false);
  });

  it("records inline comment publish failures with finding details", () => {
    const errors: string[] = [];
    const failureError = new Error("HTTP 500: server error");

    const records = recordInlineFailures(errors, [
      { finding: FINDING, error: failureError }
    ]);

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      code: "GITHUB_INLINE_POST_FAILED",
      stage: "publishing",
      recoverable: true,
      details: {
        findingId: "orb_001",
        file: "src/auth/reset.ts",
        line: 42
      }
    });
    expect(errors).toEqual([
      "[publishing] GITHUB_INLINE_POST_FAILED: HTTP 500: server error {\"findingId\":\"orb_001\",\"file\":\"src/auth/reset.ts\",\"line\":42}"
    ]);
  });

  it("keeps structured provider details for a publish failure", () => {
    const errors: string[] = [];
    const providerError = gitProviderError(
      "GITHUB_INLINE_POST_FAILED",
      "Cannot post a review comment on src/auth/reset.ts:42",
      { status: 422, message: "line is not part of the diff" }
    );

    const records = recordInlineFailures(errors, [
      { finding: FINDING, error: providerError }
    ]);

    expect(records[0]?.stage).toBe("git_provider");
    expect(records[0]?.details).toEqual({
      status: 422,
      findingId: "orb_001",
      file: "src/auth/reset.ts",
      line: 42
    });
    expect(errors[0]).toContain("422");
    expect(errors[0]).toContain("src/auth/reset.ts:42");
  });
});

describe("failedReviewSummary", () => {
  it("returns a neutral low-risk summary with a reason", () => {
    const summary = failedReviewSummary("The review could not complete.");

    expect(summary).toEqual({
      risk_level: "low",
      text: "The review could not complete.",
      changed_areas: [],
      review_focus: [],
      test_observations: []
    });
  });
});
