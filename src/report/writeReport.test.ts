import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TOOL_VERSION } from "../version.js";
import type { PublishedComment } from "../schemas/comments.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import type { PullRequestContext } from "../schemas/git.js";
import type { ReviewStats, ReviewSummary, SkippedFile } from "../schemas/reports.js";
import { PROMPT_VERSION } from "../skills/prompts/base.js";
import { buildReport, DEFAULT_REPORT_PATH, writeReport, type BuildReportInput } from "./writeReport.js";

const PR: PullRequestContext = {
  provider: "github",
  owner: "acme",
  repo: "api",
  number: 42,
  title: "Add password reset flow",
  body: "Resets passwords by email.",
  baseSha: "abc123",
  headSha: "def456",
  author: "dev"
};

const SUMMARY: ReviewSummary = {
  risk_level: "medium",
  text: "This PR adds password reset functionality and modifies token handling.",
  changed_areas: ["auth", "email"],
  review_focus: ["token expiry", "rate limiting"],
  test_observations: ["Expiry tests are missing."]
};

const STATS: ReviewStats = {
  files_changed: 5,
  files_reviewed: 4,
  files_skipped: 1,
  diff_chars: 18700,
  findings_total: 4,
  findings_valid: 3,
  findings_published: 3
};

const SKIPPED: SkippedFile[] = [{ path: "package-lock.json", reason: "Excluded by path rule." }];

const FINDING: ValidatedFinding = {
  id: "orb_001",
  file: "src/auth/reset.ts",
  line: 87,
  severity: "high",
  category: "security",
  title: "Token expiry is not checked",
  message: "The expiry is not validated.",
  suggestion: "Check expiry before reset.",
  confidence: 0.91,
  sourceSkill: "combined_review",
  valid: true,
  validationErrors: [],
  publishable: true
};

const COMMENT: PublishedComment = {
  id: 77,
  type: "summary",
  url: "https://github.com/acme/api/pull/42#issuecomment-77"
};

function input(overrides: Partial<BuildReportInput> = {}): BuildReportInput {
  return {
    pr: PR,
    model: "qwen2.5-coder-32b",
    summary: SUMMARY,
    stats: STATS,
    skippedFiles: SKIPPED,
    findings: [FINDING],
    publishedComments: [COMMENT],
    errors: ["a warning"],
    createdAt: "2026-12-16T00:00:00.000Z",
    ...overrides
  };
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "orb-report-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("buildReport", () => {
  it("populates all report fields", () => {
    const report = buildReport(input());

    expect(report).toMatchObject({
      tool: "OpenReviewBot",
      version: TOOL_VERSION,
      prompt_version: PROMPT_VERSION,
      provider: "github",
      repository: "acme/api",
      pull_request: 42,
      pr_title: "Add password reset flow",
      head_sha: "def456",
      model: "qwen2.5-coder-32b",
      risk_level: "medium",
      summary: SUMMARY,
      stats: STATS,
      skipped_files: SKIPPED,
      findings: [FINDING],
      published_comments: [COMMENT],
      errors: ["a warning"],
      created_at: "2026-12-16T00:00:00.000Z"
    });
  });

  it("uses the prompt version constant", () => {
    const report = buildReport(input());

    expect(report.prompt_version).toBe(PROMPT_VERSION);
    expect(PROMPT_VERSION).toBe("combined-review-v0.1");
  });

  it("defaults optional arrays and timestamps", () => {
    const report = buildReport(
      input({
        skippedFiles: undefined,
        findings: undefined,
        publishedComments: undefined,
        errors: undefined,
        createdAt: undefined
      })
    );

    expect(report.skipped_files).toEqual([]);
    expect(report.findings).toEqual([]);
    expect(report.published_comments).toEqual([]);
    expect(report.errors).toEqual([]);
    expect(report.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("supports explicit version overrides", () => {
    const report = buildReport(
      input({ version: "9.9.9", promptVersion: "combined-review-v9" })
    );

    expect(report.version).toBe("9.9.9");
    expect(report.prompt_version).toBe("combined-review-v9");
  });

  it("rejects an invalid report", () => {
    expect(() =>
      buildReport(input({ pr: { ...PR, number: 0 } }))
    ).toThrow();
  });
});

describe("writeReport", () => {
  it("writes the JSON report to the requested path", async () => {
    const directory = await tempDirectory();
    const path = join(directory, "nested", "openreviewbot-report.json");
    const report = buildReport(input());

    await writeReport(path, report);

    const content = await readFile(path, "utf8");
    expect(content.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(content) as Record<string, unknown>;
    expect(parsed["tool"]).toBe("OpenReviewBot");
    expect(parsed["prompt_version"]).toBe(PROMPT_VERSION);
    expect(parsed["stats"]).toEqual(STATS);
    expect(parsed["findings"]).toHaveLength(1);
    const fileInfo = await stat(path);
    expect(fileInfo.isFile()).toBe(true);
  });

  it("writes to the default report path name", async () => {
    const directory = await tempDirectory();
    const path = join(directory, DEFAULT_REPORT_PATH);

    await writeReport(path, buildReport(input()));

    expect(DEFAULT_REPORT_PATH).toBe("openreviewbot-report.json");
    const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(parsed["repository"]).toBe("acme/api");
  });

  it("rejects an invalid report without writing a file", async () => {
    const directory = await tempDirectory();
    const path = join(directory, "invalid.json");
    const invalid = { ...buildReport(input()), tool: "OtherBot" } as unknown as ReturnType<
      typeof buildReport
    >;

    await expect(writeReport(path, invalid)).rejects.toThrow();
    await expect(stat(path)).rejects.toThrow();
  });
});
