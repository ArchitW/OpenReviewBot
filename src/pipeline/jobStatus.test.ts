import { describe, expect, it, vi } from "vitest";
import type { Severity } from "../schemas/config.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import type { ReviewReport } from "../schemas/reports.js";
import {
  determineExitCode,
  EXIT_BLOCKING_FINDINGS,
  EXIT_ERROR,
  EXIT_SUCCESS,
  findBlockingFindings,
  shouldFail
} from "./jobStatus.js";

function finding(overrides: Partial<ValidatedFinding> = {}): ValidatedFinding {
  return {
    id: "orb_001",
    file: "src/auth/reset.ts",
    line: 42,
    severity: "critical",
    category: "security",
    title: "Token can be forged",
    message: "The token is not verified.",
    suggestion: "Verify the signature.",
    confidence: 0.95,
    sourceSkill: "combined_review",
    valid: true,
    validationErrors: [],
    publishable: true,
    ...overrides
  };
}

function report(findings: ValidatedFinding[] = []): ReviewReport {
  return {
    tool: "OpenReviewBot",
    version: "0.1.0",
    provider: "github",
    repository: "acme/api",
    pull_request: 42,
    pr_title: "Add reset",
    head_sha: "def",
    model: "test-model",
    risk_level: "high",
    summary: {
      risk_level: "high",
      text: "Summary",
      changed_areas: [],
      review_focus: [],
      test_observations: []
    },
    stats: {
      files_changed: 1,
      files_reviewed: 1,
      files_skipped: 0,
      diff_chars: 100,
      findings_total: findings.length,
      findings_valid: findings.length,
      findings_published: findings.length
    },
    skipped_files: [],
    findings,
    published_comments: [],
    errors: [],
    created_at: "2026-12-16T00:00:00.000Z"
  };
}

const DEFAULT_FAIL_ON: Severity[] = ["critical"];

describe("findBlockingFindings", () => {
  it("returns publishable findings whose severity is in fail_on", () => {
    const critical = finding({ id: "critical" });
    const high = finding({ id: "high", severity: "high" });
    const notPublishable = finding({ id: "draft", publishable: false });

    const blocking = findBlockingFindings(report([critical, high, notPublishable]), ["critical"]);

    expect(blocking.map((item) => item.id)).toEqual(["critical"]);
  });

  it("supports multiple severities in fail_on", () => {
    const findings = [
      finding({ id: "critical", severity: "critical" }),
      finding({ id: "high", severity: "high" }),
      finding({ id: "medium", severity: "medium" })
    ];

    const blocking = findBlockingFindings(report(findings), ["critical", "high"]);

    expect(blocking.map((item) => item.id)).toEqual(["critical", "high"]);
  });
});

describe("shouldFail", () => {
  it("fails on a critical finding with the default fail_on", () => {
    expect(shouldFail(report([finding()]), DEFAULT_FAIL_ON)).toBe(true);
  });

  it("passes on a high finding when fail_on only has critical", () => {
    expect(shouldFail(report([finding({ severity: "high" })]), DEFAULT_FAIL_ON)).toBe(false);
  });

  it("fails on a high finding when fail_on includes high", () => {
    expect(shouldFail(report([finding({ severity: "high" })]), ["high", "critical"])).toBe(true);
  });

  it("does not fail on findings that are not publishable", () => {
    expect(shouldFail(report([finding({ publishable: false })]), DEFAULT_FAIL_ON)).toBe(false);
  });

  it("never fails on findings in dry-run mode", () => {
    expect(shouldFail(report([finding()]), DEFAULT_FAIL_ON, { dryRun: true })).toBe(false);
  });

  it("passes when there are no findings", () => {
    expect(shouldFail(report([]), DEFAULT_FAIL_ON)).toBe(false);
  });
});

describe("determineExitCode", () => {
  it("returns exit code 2 for a blocking critical finding", () => {
    const log = vi.fn<(message: string) => void>();

    const code = determineExitCode(report([finding()]), DEFAULT_FAIL_ON, { log });

    expect(code).toBe(EXIT_BLOCKING_FINDINGS);
    expect(code).toBe(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("orb_001"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Token can be forged"));
  });

  it("returns exit code 0 when a high finding is not in fail_on", () => {
    const code = determineExitCode(
      report([finding({ severity: "high" })]),
      DEFAULT_FAIL_ON,
      { log: () => undefined }
    );

    expect(code).toBe(EXIT_SUCCESS);
  });

  it("returns exit code 0 for critical findings in dry-run mode", () => {
    const log = vi.fn<(message: string) => void>();

    const code = determineExitCode(report([finding()]), DEFAULT_FAIL_ON, {
      dryRun: true,
      log
    });

    expect(code).toBe(EXIT_SUCCESS);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
  });

  it("returns exit code 1 for an LLM error when strict is true", () => {
    const code = determineExitCode(report([]), DEFAULT_FAIL_ON, {
      hasLlmError: true,
      strict: true,
      log: () => undefined
    });

    expect(code).toBe(EXIT_ERROR);
  });

  it("returns exit code 0 for an LLM error when strict is false", () => {
    const code = determineExitCode(report([]), DEFAULT_FAIL_ON, {
      hasLlmError: true,
      strict: false,
      log: () => undefined
    });

    expect(code).toBe(EXIT_SUCCESS);
  });

  it("prefers exit code 2 for blocking findings even with an LLM error", () => {
    const code = determineExitCode(report([finding()]), DEFAULT_FAIL_ON, {
      hasLlmError: true,
      strict: true,
      log: () => undefined
    });

    expect(code).toBe(EXIT_BLOCKING_FINDINGS);
  });

  it("returns exit code 1 in dry-run mode with a strict LLM error", () => {
    const code = determineExitCode(report([finding()]), DEFAULT_FAIL_ON, {
      dryRun: true,
      hasLlmError: true,
      strict: true,
      log: () => undefined
    });

    expect(code).toBe(EXIT_ERROR);
  });
});
