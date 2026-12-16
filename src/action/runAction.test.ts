import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitProvider } from "../git/GitProvider.js";
import { LLMClientError } from "../llm/errors.js";
import type { LLMClient } from "../llm/LLMClient.js";
import type { InlineComment, PublishedComment, SummaryComment } from "../schemas/comments.js";
import type { ChangedFile, PullRequestContext } from "../schemas/git.js";
import type { LLMRequest, NormalizedLLMResponse } from "../schemas/llm.js";
import { runAction, type ActionCore } from "./runAction.js";

const PR: PullRequestContext = {
  provider: "github",
  owner: "acme",
  repo: "api",
  number: 42,
  title: "Add reset",
  body: "",
  baseSha: "abc",
  headSha: "def",
  author: "dev"
};

const CHANGED_FILE: ChangedFile = {
  path: "src/auth/reset.ts",
  status: "modified",
  additions: 1,
  deletions: 0,
  changes: 1,
  patch: "@@ -0,0 +1 @@\n+resetPassword(token)"
};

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

function criticalFinding(): Record<string, unknown> {
  return {
    file: "src/auth/reset.ts",
    line: 1,
    severity: "critical",
    category: "security",
    title: "Token is not validated",
    message: "The reset token is not validated.",
    suggestion: "Validate the token.",
    confidence: 0.95
  };
}

function fakeCore(inputs: Record<string, string> = {}): ActionCore & {
  getInput: ReturnType<typeof vi.fn>;
  setFailed: ReturnType<typeof vi.fn>;
  warning: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  debug: ReturnType<typeof vi.fn>;
} {
  return {
    getInput: vi.fn<(name: string) => string>((name) => inputs[name] ?? ""),
    setFailed: vi.fn<(message: string) => void>(),
    warning: vi.fn<(message: string) => void>(),
    info: vi.fn<(message: string) => void>(),
    debug: vi.fn<(message: string) => void>()
  };
}

function fakeGit(): GitProvider {
  let nextId = 0;
  return {
    getPullRequestContext: vi.fn<() => Promise<PullRequestContext>>(() => Promise.resolve(PR)),
    getChangedFiles: vi.fn<() => Promise<ChangedFile[]>>(() => Promise.resolve([CHANGED_FILE])),
    postSummaryComment: vi.fn<
      (comment: SummaryComment, options?: { updateExisting?: boolean }) => Promise<PublishedComment>
    >(() =>
      Promise.resolve({ id: 1, type: "summary", url: "https://github.com/acme/api/pull/42#c1" })
    ),
    postInlineComments: vi.fn<(comments: InlineComment[]) => Promise<PublishedComment[]>>(
      (comments) => {
        nextId += 1;
        return Promise.resolve(
          comments.map((comment) => ({
            id: 100 + nextId,
            type: "inline" as const,
            file: comment.file,
            line: comment.line,
            findingId: comment.findingId,
            url: `https://github.com/acme/api/pull/42#discussion_r${100 + nextId}`
          }))
        );
      }
    ),
    setCheckStatus: vi.fn<() => Promise<void>>(() => Promise.resolve())
  };
}

function fakeLLM(contentOrError: string | Error): LLMClient {
  const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() => {
    if (contentOrError instanceof Error) {
      return Promise.reject(contentOrError);
    }
    return Promise.resolve({ content: contentOrError, model: "test-model" });
  });
  return { chat, defaults: { model: "test-model", temperature: 0.1, max_tokens: 2048 } };
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function writeConfig(lines: string[] = []): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "orb-action-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "config.yml");
  const base = [
    "llm:",
    "  base_url: https://llm.example.com/v1",
    "  model: test-model",
    "  api_key_env: OPENREVIEWBOT_TEST_LLM_KEY"
  ];
  await writeFile(path, [...base, ...lines].join("\n"), "utf8");
  return path;
}

function writeReportFile(): ReturnType<typeof vi.fn> {
  return vi.fn<(path: string, report: unknown) => Promise<void>>(() => Promise.resolve());
}

describe("runAction", () => {
  it("runs the pipeline and succeeds on non-blocking findings", async () => {
    const configPath = await writeConfig();
    const core = fakeCore({ config: configPath });
    const writeReport = writeReportFile();
    const finding = { ...criticalFinding(), severity: "high" };

    const code = await runAction({
      core,
      env: {},
      git: fakeGit(),
      llm: fakeLLM(review([finding])),
      writeReport
    });

    expect(code).toBe(0);
    expect(core.setFailed).not.toHaveBeenCalled();
    expect(core.info).toHaveBeenCalledWith(expect.stringContaining("Reviewing acme/api#42"));
    expect(writeReport).toHaveBeenCalledTimes(1);
  });

  it("calls setFailed for blocking findings", async () => {
    const configPath = await writeConfig();
    const core = fakeCore({ config: configPath, "fail-on": "critical" });
    const writeReport = writeReportFile();

    const code = await runAction({
      core,
      env: {},
      git: fakeGit(),
      llm: fakeLLM(review([criticalFinding()])),
      writeReport
    });

    expect(code).toBe(2);
    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringContaining("blocking issues")
    );
  });

  it("applies fail-on and max-comments inputs as config overrides", async () => {
    const configPath = await writeConfig(["review:", "  fail_on:", "    - critical", "  max_comments: 20"]);
    const core = fakeCore({
      config: configPath,
      "fail-on": "high",
      "max-comments": "1"
    });
    const writeReport = writeReportFile();
    const finding = { ...criticalFinding(), severity: "high" };

    const code = await runAction({
      core,
      env: {},
      git: fakeGit(),
      llm: fakeLLM(review([finding])),
      writeReport
    });

    expect(code).toBe(2);
    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringContaining("blocking issues")
    );
  });

  it("warns for a non-blocking LLM error and keeps the run successful", async () => {
    const configPath = await writeConfig();
    const core = fakeCore({ config: configPath });
    const writeReport = writeReportFile();
    const error = new LLMClientError({
      code: "LLM_NETWORK_ERROR",
      message: "network down",
      stage: "llm",
      recoverable: true
    });

    const code = await runAction({
      core,
      env: {},
      git: fakeGit(),
      llm: fakeLLM(error),
      writeReport
    });

    expect(code).toBe(0);
    expect(core.setFailed).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalledWith(
      expect.stringContaining("LLM_NETWORK_ERROR")
    );
  });

  it("sets failed when config loading throws", async () => {
    const core = fakeCore({ config: "/nonexistent/missing-config.yml" });
    const writeReport = writeReportFile();

    const code = await runAction({
      core,
      env: {},
      git: fakeGit(),
      llm: fakeLLM(review([])),
      writeReport
    });

    expect(code).toBe(1);
    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringContaining("LLM configuration is incomplete")
    );
  });

  it("sets failed for invalid action input before running the pipeline", async () => {
    const core = fakeCore({ config: "/nonexistent/config.yml", "fail-on": "blocker" });
    const git = fakeGit();

    const code = await runAction({
      core,
      env: {},
      git,
      llm: fakeLLM(review([])),
      writeReport: writeReportFile()
    });

    expect(code).toBe(1);
    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringContaining("Invalid fail-on severity")
    );
    expect(git.getPullRequestContext).not.toHaveBeenCalled();
  });

  it("sets failed when the pipeline throws", async () => {
    const configPath = await writeConfig();
    const core = fakeCore({ config: configPath });
    const git = fakeGit();
    git.getPullRequestContext = vi.fn(() => Promise.reject(new Error("github down")));

    const code = await runAction({
      core,
      env: {},
      git,
      llm: fakeLLM(review([])),
      writeReport: writeReportFile()
    });

    expect(code).toBe(1);
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("github down"));
  });
});
