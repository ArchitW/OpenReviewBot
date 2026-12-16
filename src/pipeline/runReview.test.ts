import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitProvider } from "../git/GitProvider.js";
import { LLMClientError } from "../llm/errors.js";
import type { LLMClient } from "../llm/LLMClient.js";
import type { InlineComment, PublishedComment, SummaryComment } from "../schemas/comments.js";
import type { ChangedFile, PullRequestContext } from "../schemas/git.js";
import type { LLMRequest, NormalizedLLMResponse } from "../schemas/llm.js";
import type { ReviewReport } from "../schemas/reports.js";
import type { RuntimeContext } from "../schemas/runtime.js";
import { runOpenReviewBot, type PipelineLogger } from "./runReview.js";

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

const CHANGED_FILES: ChangedFile[] = [
  {
    path: "src/auth/reset.ts",
    status: "modified",
    additions: 2,
    deletions: 0,
    changes: 2,
    patch: "@@ -0,0 +1,2 @@\n+const token = getToken()\n+resetPassword(token)"
  },
  {
    path: "package-lock.json",
    status: "modified",
    additions: 10,
    deletions: 2,
    changes: 12,
    patch: "@@ -1 +1 @@\n+lock"
  }
];

function validReview(findings: unknown[]): string {
  return JSON.stringify({
    summary: {
      risk_level: "medium",
      text: "Adds password reset handling.",
      changed_areas: ["auth"],
      review_focus: ["token expiry"],
      test_observations: ["expiry tests missing"]
    },
    findings
  });
}

function finding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    file: "src/auth/reset.ts",
    line: 2,
    severity: "high",
    category: "security",
    title: "Token expiry is not checked",
    message: "The token is used without expiry validation.",
    suggestion: "Check token expiry.",
    confidence: 0.91,
    ...overrides
  };
}

function createLogger(): PipelineLogger & {
  debug: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
} {
  return {
    debug: vi.fn<(message: string) => void>(),
    info: vi.fn<(message: string) => void>(),
    warn: vi.fn<(message: string) => void>(),
    error: vi.fn<(message: string) => void>()
  };
}

function fakeGit(options: {
  files?: ChangedFile[];
  failInlineFindingIds?: string[];
  failSummary?: boolean;
} = {}): GitProvider & {
  getPullRequestContext: ReturnType<typeof vi.fn>;
  getChangedFiles: ReturnType<typeof vi.fn>;
  postSummaryComment: ReturnType<typeof vi.fn>;
  postInlineComments: ReturnType<typeof vi.fn>;
  setCheckStatus: ReturnType<typeof vi.fn>;
} {
  let nextCommentId = 100;
  const failInline = new Set(options.failInlineFindingIds ?? []);

  const postInlineComments = vi.fn<
    (comments: InlineComment[]) => Promise<PublishedComment[]>
  >((comments) => {
    const results: PublishedComment[] = [];
    for (const comment of comments) {
      if (comment.findingId !== undefined && failInline.has(comment.findingId)) {
        return Promise.reject(new Error(`failed to post ${comment.findingId}`));
      }
      nextCommentId += 1;
      results.push({
        id: nextCommentId,
        type: "inline",
        file: comment.file,
        line: comment.line,
        findingId: comment.findingId,
        url: `https://github.com/acme/api/pull/42#discussion_r${nextCommentId}`
      });
    }
    return Promise.resolve(results);
  });

  const postSummaryComment = vi.fn<
    (comment: SummaryComment, options?: { updateExisting?: boolean }) => Promise<PublishedComment>
  >(() => {
    if (options.failSummary === true) {
      return Promise.reject(new Error("summary failed"));
    }
    return Promise.resolve({
      id: 77,
      type: "summary",
      url: "https://github.com/acme/api/pull/42#issuecomment-77"
    });
  });

  return {
    getPullRequestContext: vi.fn<() => Promise<PullRequestContext>>(() => Promise.resolve(PR)),
    getChangedFiles: vi.fn<() => Promise<ChangedFile[]>>(() =>
      Promise.resolve(options.files ?? CHANGED_FILES)
    ),
    postSummaryComment,
    postInlineComments,
    setCheckStatus: vi.fn<() => Promise<void>>(() => Promise.resolve())
  };
}

function fakeLLM(contentOrError: string | Error): LLMClient & {
  chat: ReturnType<typeof vi.fn>;
} {
  const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() => {
    if (contentOrError instanceof Error) {
      return Promise.reject(contentOrError);
    }
    return Promise.resolve({ content: contentOrError, model: "test-model" });
  });
  return {
    chat,
    defaults: { model: "test-model", temperature: 0.1, max_tokens: 2048 }
  };
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

async function setup(configLines: string[] = []): Promise<{
  directory: string;
  configPath: string;
  reportPath: string;
  runtime: RuntimeContext;
}> {
  const directory = await mkdtemp(join(tmpdir(), "orb-pipeline-"));
  temporaryDirectories.push(directory);
  const configPath = join(directory, "config.yml");
  const reportPath = join(directory, "report.json");
  const defaultConfig = [
    "llm:",
    "  base_url: https://llm.example.com/v1",
    "  model: test-model",
    "  api_key_env: OPENREVIEWBOT_TEST_LLM_KEY",
    "  temperature: 0.1",
    "  max_tokens: 2048",
    "  timeout_seconds: 10",
    "  retries: 1"
  ];
  await writeFile(configPath, [...defaultConfig, ...configLines].join("\n"), "utf8");
  const runtime: RuntimeContext = {
    mode: "cli",
    dryRun: false,
    configPath,
    reportPath,
    logLevel: "info",
    provider: "github"
  };
  return { directory, configPath, reportPath, runtime };
}

async function readReport(path: string): Promise<ReviewReport> {
  return JSON.parse(await readFile(path, "utf8")) as ReviewReport;
}

describe("runOpenReviewBot", () => {
  it("runs the full pipeline and writes a report", async () => {
    const { configPath, reportPath, runtime } = await setup();
    const git = fakeGit();
    const llm = fakeLLM(validReview([finding()]));
    const logger = createLogger();

    const code = await runOpenReviewBot(
      { ...runtime, configPath },
      { git, llm, env: {}, logger }
    );

    expect(code).toBe(0);
    expect(git.getPullRequestContext).toHaveBeenCalledTimes(1);
    expect(git.getChangedFiles).toHaveBeenCalledWith(42);
    expect(llm.chat).toHaveBeenCalledTimes(1);
    const request = llm.chat.mock.calls[0]?.[0] as LLMRequest;
    expect(request.messages[1]?.content).toContain("PR Title:\nAdd password reset flow");
    expect(git.postInlineComments).toHaveBeenCalledTimes(1);
    expect(git.postSummaryComment).toHaveBeenCalledTimes(1);
    const inlineComment = (git.postInlineComments.mock.calls[0]?.[0] as InlineComment[])[0];
    expect(inlineComment).toMatchObject({
      file: "src/auth/reset.ts",
      line: 2,
      side: "RIGHT",
      findingId: "orb_001"
    });
    const summaryComment = git.postSummaryComment.mock.calls[0]?.[0] as SummaryComment;
    expect(summaryComment.body).toContain("<!-- openreviewbot-summary -->");
    expect(summaryComment.body).toContain("Token expiry is not checked");

    const report = await readReport(reportPath);
    expect(report.repository).toBe("acme/api");
    expect(report.pull_request).toBe(42);
    expect(report.pr_title).toBe("Add password reset flow");
    expect(report.head_sha).toBe("def456");
    expect(report.model).toBe("test-model");
    expect(report.risk_level).toBe("medium");
    expect(report.prompt_version).toBe("combined-review-v0.1");
    expect(report.stats).toMatchObject({
      files_changed: 2,
      files_reviewed: 1,
      files_skipped: 1,
      findings_total: 1,
      findings_valid: 1,
      findings_published: 1
    });
    expect(report.stats.diff_chars).toBeGreaterThan(0);
    expect(report.skipped_files).toHaveLength(1);
    expect(report.skipped_files[0]?.path).toBe("package-lock.json");
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      id: "orb_001",
      file: "src/auth/reset.ts",
      line: 2,
      publishable: true
    });
    expect(report.published_comments.map((comment) => comment.type)).toEqual([
      "inline",
      "summary"
    ]);
    expect(report.errors).toEqual([]);
  });

  it("returns exit code 2 for a critical finding in fail_on", async () => {
    const { runtime } = await setup();
    const git = fakeGit();
    const llm = fakeLLM(validReview([finding({ severity: "critical" })]));
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    expect(code).toBe(2);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("blocking finding")
    );
  });

  it("respects fail_on when high is not listed", async () => {
    const { runtime } = await setup();
    const git = fakeGit();
    const llm = fakeLLM(validReview([finding({ severity: "high" })]));
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    expect(code).toBe(0);
  });

  it("does not publish comments in dry-run mode and never fails on findings", async () => {
    const { reportPath, runtime } = await setup();
    const git = fakeGit();
    const llm = fakeLLM(validReview([finding({ severity: "critical" })]));
    const logger = createLogger();

    const code = await runOpenReviewBot(
      { ...runtime, dryRun: true },
      { git, llm, env: {}, logger }
    );

    expect(code).toBe(0);
    expect(git.postInlineComments).not.toHaveBeenCalled();
    expect(git.postSummaryComment).not.toHaveBeenCalled();
    const report = await readReport(reportPath);
    expect(report.findings).toHaveLength(1);
    expect(report.published_comments).toEqual([]);
    expect(report.stats.findings_published).toBe(0);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("Dry run summary"));
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("Dry run finding"));
  });

  it("degrades gracefully when the LLM fails", async () => {
    const { reportPath, runtime } = await setup();
    const git = fakeGit();
    const llmError = new LLMClientError({
      code: "LLM_NETWORK_ERROR",
      message: "network down",
      stage: "llm",
      recoverable: true
    });
    const llm = fakeLLM(llmError);
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    expect(code).toBe(0);
    expect(git.postInlineComments).not.toHaveBeenCalled();
    expect(git.postSummaryComment).toHaveBeenCalledTimes(1);
    const report = await readReport(reportPath);
    expect(report.errors).toContain("[llm] LLM_NETWORK_ERROR: network down");
    expect(report.findings).toEqual([]);
    expect(report.summary.text).toContain("could not complete");
  });

  it("returns exit code 1 for an LLM failure in strict mode", async () => {
    const { runtime } = await setup(["strict: true"]);
    const git = fakeGit();
    const llmError = new LLMClientError({
      code: "LLM_TIMEOUT",
      message: "timed out",
      stage: "llm",
      recoverable: true
    });
    const llm = fakeLLM(llmError);
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    expect(code).toBe(1);
  });

  it("continues after an inline comment failure and includes failed findings in the summary", async () => {
    const { reportPath, runtime } = await setup();
    const git = fakeGit({ failInlineFindingIds: ["orb_001"] });
    const llm = fakeLLM(
      validReview([
        finding({ line: 1, title: "First issue" }),
        finding({ line: 2, title: "Second issue" })
      ])
    );
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    expect(code).toBe(0);
    expect(git.postInlineComments).toHaveBeenCalledTimes(2);
    expect(git.postSummaryComment).toHaveBeenCalledTimes(1);
    const summaryComment = git.postSummaryComment.mock.calls[0]?.[0] as SummaryComment;
    expect(summaryComment.body).toContain("First issue (not published)");
    expect(summaryComment.body).toContain("Second issue");
    const report = await readReport(reportPath);
    expect(report.errors.join("\n")).toContain("GITHUB_INLINE_POST_FAILED");
    expect(report.stats.findings_published).toBe(1);
    expect(report.findings).toHaveLength(2);
    expect(report.published_comments.filter((comment) => comment.type === "inline")).toHaveLength(1);
  });

  it("continues when the summary comment fails", async () => {
    const { reportPath, runtime } = await setup();
    const git = fakeGit({ failSummary: true });
    const llm = fakeLLM(validReview([finding()]));
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    expect(code).toBe(0);
    expect(git.postInlineComments).toHaveBeenCalledTimes(1);
    const report = await readReport(reportPath);
    expect(report.errors.join("\n")).toContain("GITHUB_SUMMARY_POST_FAILED");
    expect(report.published_comments.filter((comment) => comment.type === "inline")).toHaveLength(1);
  });

  it("redacts secrets before calling the LLM", async () => {
    const { runtime } = await setup();
    const token = "gh" + "p_1234567890abcdefghijklmnopqrstuvwxyz";
    const files: ChangedFile[] = [
      {
        path: "src/auth/reset.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        changes: 1,
        patch: `@@ -0,0 +1 @@\n+const token = "${token}"`
      }
    ];
    const git = fakeGit({ files });
    const llm = fakeLLM(validReview([]));
    const logger = createLogger();

    await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    const request = llm.chat.mock.calls[0]?.[0] as LLMRequest;
    expect(JSON.stringify(request.messages)).not.toContain(token);
    expect(JSON.stringify(request.messages)).toContain("[REDACTED_SECRET]");
  });

  it("writes a report without calling the LLM when no files are reviewable", async () => {
    const { reportPath, runtime } = await setup();
    const git = fakeGit({ files: [CHANGED_FILES[1] as ChangedFile] });
    const llm = fakeLLM(validReview([finding()]));
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { git, llm, env: {}, logger });

    expect(code).toBe(0);
    expect(llm.chat).not.toHaveBeenCalled();
    const report = await readReport(reportPath);
    expect(report.summary.text).toContain("No reviewable files");
    expect(report.stats.files_reviewed).toBe(0);
    expect(report.findings).toEqual([]);
  });

  it("fails fast on an invalid config before touching the git provider", async () => {
    const { runtime } = await setup(["review:", "  min_confidence: 5"]);
    const git = fakeGit();

    await expect(
      runOpenReviewBot(runtime, { git, llm: fakeLLM(validReview([])), env: {} })
    ).rejects.toThrow(/Config validation failed/);
    expect(git.getPullRequestContext).not.toHaveBeenCalled();
  });

  it("returns 0 and does not write a report when the config disables the bot", async () => {
    const { configPath, reportPath } = await setup(["enabled: false"]);
    const runtime: RuntimeContext = {
      mode: "cli",
      dryRun: false,
      configPath,
      reportPath,
      logLevel: "info",
      provider: "github"
    };
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { env: {}, logger });

    expect(code).toBe(0);
    await expect(stat(reportPath)).rejects.toThrow();
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("disabled"));
  });

  it("returns 0 when no pull request context exists", async () => {
    const { runtime } = await setup();
    const logger = createLogger();

    const code = await runOpenReviewBot(runtime, { env: {}, logger });

    expect(code).toBe(0);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("No pull request context"));
  });

  it("requires GITHUB_TOKEN when creating the default provider for a PR", async () => {
    const { runtime } = await setup();
    const logger = createLogger();

    await expect(
      runOpenReviewBot(runtime, {
        env: {},
        selection: { owner: "acme", repo: "api", number: 42 },
        logger
      })
    ).rejects.toThrow("GITHUB_TOKEN");
  });
});
