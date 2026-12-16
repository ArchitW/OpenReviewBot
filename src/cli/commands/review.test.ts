import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitProvider } from "../../git/GitProvider.js";
import type { LLMClient } from "../../llm/LLMClient.js";
import type { InlineComment, PublishedComment, SummaryComment } from "../../schemas/comments.js";
import type { ChangedFile, PullRequestContext } from "../../schemas/git.js";
import type { LLMRequest, NormalizedLLMResponse } from "../../schemas/llm.js";
import type { PipelineLogger } from "../../pipeline/runReview.js";
import { EXIT_BLOCKING_FINDINGS, EXIT_ERROR, EXIT_SUCCESS, runReview } from "./review.js";

const savedEnv = new Map<string, string | undefined>();
const ENV_KEYS = ["LLM_BASE_URL", "LLM_MODEL", "LLM_API_KEY"];

let workDir = "";
let warnSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

const VALID_CONFIG = [
  "llm:",
  "  base_url: https://llm.example.com/v1",
  "  model: test-model"
];

const PR: PullRequestContext = {
  provider: "github",
  owner: "acme",
  repo: "api",
  number: 12,
  title: "Add reset",
  body: "",
  baseSha: "abc",
  headSha: "def",
  author: "dev"
};

const CHANGED_FILE: ChangedFile = {
  path: "src/reset.ts",
  status: "modified",
  additions: 1,
  deletions: 0,
  changes: 1,
  patch: "@@ -0,0 +1 @@\n+resetPassword(token)"
};

function writeConfig(name: string, lines: string[]): string {
  const path = join(workDir, name);
  writeFileSync(path, lines.join("\n"), "utf-8");
  return path;
}

function logged(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
}

function fakeGit(): GitProvider {
  return {
    getPullRequestContext: vi.fn<() => Promise<PullRequestContext>>(() => Promise.resolve(PR)),
    getChangedFiles: vi.fn<() => Promise<ChangedFile[]>>(() => Promise.resolve([CHANGED_FILE])),
    postSummaryComment: vi.fn<
      (comment: SummaryComment, options?: { updateExisting?: boolean }) => Promise<PublishedComment>
    >(() => Promise.resolve({ id: 1, type: "summary", url: "https://example.test/summary" })),
    postInlineComments: vi.fn<(comments: InlineComment[]) => Promise<PublishedComment[]>>(
      (comments) =>
        Promise.resolve(
          comments.map((comment, index) => ({
            id: 100 + index,
            type: "inline" as const,
            file: comment.file,
            line: comment.line,
            findingId: comment.findingId,
            url: `https://example.test/comment/${100 + index}`
          }))
        )
    ),
    setCheckStatus: vi.fn<() => Promise<void>>(() => Promise.resolve())
  };
}

function fakeLLM(content: string): LLMClient {
  const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() =>
    Promise.resolve({ content, model: "test-model" })
  );
  return { chat, defaults: { model: "test-model", temperature: 0.1, max_tokens: 2048 } };
}

function review(findings: unknown[]): string {
  return JSON.stringify({
    summary: {
      risk_level: "high",
      text: "Adds reset.",
      changed_areas: ["auth"],
      review_focus: [],
      test_observations: []
    },
    findings
  });
}

function finding(): Record<string, unknown> {
  return {
    file: "src/reset.ts",
    line: 1,
    severity: "critical",
    category: "security",
    title: "Token is not validated",
    message: "The reset token is not validated.",
    suggestion: "Validate the token.",
    confidence: 0.95
  };
}

function writeReport(): ReturnType<typeof vi.fn> {
  return vi.fn<(path: string, report: unknown) => Promise<void>>(() => Promise.resolve());
}

function logger(): PipelineLogger & {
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

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "openreviewbot-review-"));
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  savedEnv.clear();
  vi.restoreAllMocks();
  rmSync(workDir, { recursive: true, force: true });
});

const BASE_ENV = { LLM_API_KEY: "test-key" };

describe("runReview", () => {
  it("runs the pipeline with explicit repo and pull request flags", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);
    const git = fakeGit();
    const reportWriter = writeReport();

    const code = await runReview(
      { config: configPath, pr: "12", repo: "acme/api" },
      BASE_ENV,
      { git, llm: fakeLLM(review([])), writeReport: reportWriter }
    );

    expect(code).toBe(EXIT_SUCCESS);
    expect(git.getPullRequestContext).toHaveBeenCalledTimes(1);
    expect(reportWriter).toHaveBeenCalledTimes(1);
    expect(logged(warnSpy)).toContain("Mode: cli");
    expect(logged(warnSpy)).toContain("Pull request: acme/api#12");
  });

  it("returns exit code 2 for blocking findings", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    const code = await runReview(
      { config: configPath, pr: "12", repo: "acme/api" },
      BASE_ENV,
      { git: fakeGit(), llm: fakeLLM(review([finding()])), writeReport: writeReport() }
    );

    expect(code).toBe(EXIT_BLOCKING_FINDINGS);
  });

  it("reads the pull request from the GitHub Actions event", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);
    const eventPath = join(workDir, "event.json");
    writeFileSync(
      eventPath,
      JSON.stringify({ pull_request: { number: 5 }, repository: { full_name: "acme/api" } }),
      "utf-8"
    );

    const code = await runReview(
      { config: configPath },
      { ...BASE_ENV, GITHUB_EVENT_PATH: eventPath },
      { git: fakeGit(), llm: fakeLLM(review([])), writeReport: writeReport() }
    );

    expect(code).toBe(EXIT_SUCCESS);
    expect(logged(warnSpy)).toContain("Mode: github_action");
    expect(logged(warnSpy)).toContain("Pull request: acme/api#5");
  });

  it("discovers .openreviewbot.yml from a nested directory up to the git root", async () => {
    const root = join(workDir, "repo");
    const nested = join(root, "packages", "app");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(root, ".openreviewbot.yml"), VALID_CONFIG.join("\n"), "utf-8");

    const previousCwd = process.cwd();
    process.chdir(nested);
    try {
      const code = await runReview(
        { pr: "12", repo: "acme/api" },
        BASE_ENV,
        { git: fakeGit(), llm: fakeLLM(review([])), writeReport: writeReport() }
      );

      expect(code).toBe(EXIT_SUCCESS);
      expect(logged(warnSpy)).toContain(`Config: ${join(root, ".openreviewbot.yml")}`);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("prints dry-run findings to stdout without publishing comments", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);
    const git = fakeGit();
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    const code = await runReview(
      { config: configPath, dryRun: true, pr: "4", repo: "acme/api" },
      BASE_ENV,
      { git, llm: fakeLLM(review([finding()])), writeReport: writeReport() }
    );

    expect(code).toBe(EXIT_SUCCESS);
    expect(git.postInlineComments).not.toHaveBeenCalled();
    expect(git.postSummaryComment).not.toHaveBeenCalled();
    expect(logged(stdoutSpy)).toContain("Dry run finding");
    expect(logged(stdoutSpy)).toContain("Token is not validated");
  });

  it("enables debug logging and prompt metadata with --debug", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);
    const pipelineLogger = logger();

    const code = await runReview(
      { config: configPath, pr: "12", repo: "acme/api", debug: true },
      BASE_ENV,
      {
        git: fakeGit(),
        llm: fakeLLM(review([])),
        writeReport: writeReport(),
        logger: pipelineLogger
      }
    );

    expect(code).toBe(EXIT_SUCCESS);
    expect(logged(warnSpy)).toContain("Log level: debug");
    expect(pipelineLogger.debug).toHaveBeenCalledWith(
      expect.stringContaining("LLM prompt metadata")
    );
    expect(pipelineLogger.debug).toHaveBeenCalledWith(
      expect.stringContaining("LLM response metadata")
    );
  });

  it("does not log prompt metadata when privacy.log_prompt_metadata is false", async () => {
    const configPath = writeConfig("valid.yml", [
      ...VALID_CONFIG,
      "privacy:",
      "  log_prompt_metadata: false"
    ]);
    const pipelineLogger = logger();

    await runReview(
      { config: configPath, pr: "12", repo: "acme/api", debug: true },
      BASE_ENV,
      {
        git: fakeGit(),
        llm: fakeLLM(review([])),
        writeReport: writeReport(),
        logger: pipelineLogger
      }
    );

    expect(pipelineLogger.debug).not.toHaveBeenCalledWith(
      expect.stringContaining("LLM prompt metadata")
    );
  });

  it("exits 0 outside a pull request context", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    const code = await runReview({ config: configPath }, BASE_ENV);

    expect(code).toBe(EXIT_SUCCESS);
    expect(logged(warnSpy)).toContain("Not in a pull request context");
  });

  it("exits 0 when the config disables the bot", async () => {
    const configPath = writeConfig("disabled.yml", ["enabled: false", ...VALID_CONFIG]);

    const code = await runReview({ config: configPath }, BASE_ENV);

    expect(code).toBe(EXIT_SUCCESS);
    expect(logged(warnSpy)).toContain("disabled");
  });

  it("exits 1 when the LLM settings are missing", async () => {
    const configPath = writeConfig("no-llm.yml", ["enabled: true"]);

    const code = await runReview({ config: configPath }, BASE_ENV);

    expect(code).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("LLM_BASE_URL");
    expect(logged(errorSpy)).toContain("LLM_MODEL");
  });

  it("exits 1 with a clear error when the LLM API key is missing", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    const code = await runReview({ config: configPath, pr: "1", repo: "acme/api" }, {});

    expect(code).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("LLM_API_KEY");
  });

  it("validates a custom api_key_env variable", async () => {
    const configPath = writeConfig("custom-key.yml", [
      ...VALID_CONFIG,
      "  api_key_env: MY_LLM_KEY"
    ]);

    const missing = await runReview(
      { config: configPath, pr: "1", repo: "acme/api" },
      {}
    );
    expect(missing).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("MY_LLM_KEY");

    const code = await runReview(
      { config: configPath, pr: "1", repo: "acme/api" },
      { MY_LLM_KEY: "secret" },
      { git: fakeGit(), llm: fakeLLM(review([])), writeReport: writeReport() }
    );
    expect(code).toBe(EXIT_SUCCESS);
  });

  it("exits 1 on an unsupported provider", async () => {
    const code = await runReview({ provider: "gitlab" }, BASE_ENV);

    expect(code).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("Unsupported provider");
  });

  it("exits 1 on an invalid log level", async () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    const code = await runReview({ config: configPath, logLevel: "verbose" }, BASE_ENV);

    expect(code).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("Invalid log level");
  });
});
