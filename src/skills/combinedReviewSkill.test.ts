import { describe, expect, it, vi } from "vitest";
import { createLLMClient } from "../llm/index.js";
import type { LLMClient } from "../llm/index.js";
import { DEFAULT_CONFIG, type OpenReviewBotConfig } from "../schemas/config.js";
import type { CommentableLine } from "../schemas/diff.js";
import type { PullRequestContext, ReviewableFile } from "../schemas/git.js";
import type { LLMRequest, NormalizedLLMResponse } from "../schemas/llm.js";
import type { SkillInput } from "../schemas/skills.js";
import { runCombinedReviewSkill } from "./combinedReviewSkill.js";

const PR: PullRequestContext = {
  provider: "github",
  owner: "acme",
  repo: "api",
  number: 42,
  title: "Add reset",
  body: "Reset flow",
  baseSha: "abc",
  headSha: "def",
  author: "dev"
};

function config(overrides: Partial<OpenReviewBotConfig["review"]> = {}): OpenReviewBotConfig {
  const base: OpenReviewBotConfig = {
    enabled: true,
    llm: {
      provider: "openai-compatible",
      base_url: "https://llm.example.com/v1",
      model: "test-model",
      api_key_env: "LLM_API_KEY",
      temperature: 0.1,
      max_tokens: 2048,
      timeout_seconds: 30,
      retries: 1,
      response_format_json: true
    },
    review: { ...DEFAULT_CONFIG.review, ...overrides },
    skills: { ...DEFAULT_CONFIG.skills },
    paths: { ...DEFAULT_CONFIG.paths },
    comments: { ...DEFAULT_CONFIG.comments },
    privacy: { ...DEFAULT_CONFIG.privacy }
  };
  return base;
}

function file(overrides: Partial<ReviewableFile> = {}): ReviewableFile {
  return {
    path: "src/auth/reset.ts",
    status: "modified",
    additions: 2,
    deletions: 0,
    changes: 2,
    patch: "@@ -1 +1,2 @@\n+const token = getToken()\n+reset(token)",
    reviewable: true,
    language: "TypeScript",
    isGenerated: false,
    isBinary: false,
    ...overrides
  };
}

function line(overrides: Partial<CommentableLine> = {}): CommentableLine {
  return { file: "src/auth/reset.ts", line: 1, content: "const token = getToken()", ...overrides };
}

function input(overrides: Partial<SkillInput> = {}): SkillInput {
  const files = overrides.files ?? [file()];
  const lines = overrides.commentableLines ?? [line()];
  return {
    pr: PR,
    files,
    commentableLines: lines,
    config: overrides.config ?? config(),
    diffText: overrides.diffText ?? "@@ -1 +1,2 @@\n+const token = getToken()\n+reset(token)"
  };
}

function validResponse(options: {
  risk?: string;
  text?: string;
  areas?: string[];
  focus?: string[];
  tests?: string[];
  findings?: unknown[];
} = {}): string {
  return JSON.stringify({
    summary: {
      risk_level: options.risk ?? "medium",
      text: options.text ?? "Adds token reset.",
      changed_areas: options.areas ?? ["auth"],
      review_focus: options.focus ?? ["token expiry"],
      test_observations: options.tests ?? ["missing expiry test"]
    },
    findings:
      options.findings ?? [
        {
          file: "src/auth/reset.ts",
          line: 1,
          severity: "high",
          category: "security",
          title: "Token expiry is not checked",
          message: "The token is used without expiry validation.",
          suggestion: "Check token expiry.",
          confidence: 0.9
        }
      ]
  });
}

function response(content: string): NormalizedLLMResponse {
  return { content, model: "test-model" };
}

function mockClient(contents: string[]): LLMClient & { chat: ReturnType<typeof vi.fn> } {
  let index = 0;
  const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() => {
    const content = contents[Math.min(index, contents.length - 1)] ?? "";
    index += 1;
    return Promise.resolve(response(content));
  });
  return {
    chat,
    defaults: { model: "test-model", temperature: 0.1, max_tokens: 2048 }
  };
}

describe("runCombinedReviewSkill", () => {
  it("runs one combined review for a small PR", async () => {
    const llm = mockClient([validResponse()]);
    const result = await runCombinedReviewSkill(input(), llm);

    expect(result.skill).toBe("combined_review");
    expect(result.summary?.risk_level).toBe("medium");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.sourceSkill).toBe("combined_review");
    expect(result.rawResponse?.content).toContain('"risk_level"');
    expect(result.errors).toEqual([]);
    expect(llm.chat).toHaveBeenCalledTimes(1);
    const request = llm.chat.mock.calls[0]?.[0] as LLMRequest;
    expect(request.model).toBe("test-model");
    expect(request.temperature).toBe(0.1);
    expect(request.max_tokens).toBe(2048);
    expect(request.response_format).toEqual({ type: "json_object" });
    expect(request.messages[0]?.content).toContain("You are OpenReviewBot");
    expect(request.messages[1]?.content).toContain("PR Title:\nAdd reset");
  });

  it("merges summaries and deduplicates findings across chunks", async () => {
    const files = [
      file({ path: "src/a.ts", patch: "@@ -1 +1 @@\n+" + "a".repeat(180) }),
      file({ path: "src/b.ts", patch: "@@ -1 +1 @@\n+" + "b".repeat(180) })
    ];
    const lines = [
      { file: "src/a.ts", line: 1, content: "a" },
      { file: "src/b.ts", line: 1, content: "b" }
    ];
    const duplicateFinding = {
      file: "src/a.ts",
      line: 1,
      severity: "high",
      category: "bug",
      title: "Same Title",
      message: "Message a",
      suggestion: "Fix a",
      confidence: 0.9
    };
    const secondFinding = {
      file: "src/b.ts",
      line: 1,
      severity: "low",
      category: "test",
      title: "Missing test",
      message: "Message b",
      suggestion: "Add test",
      confidence: 0.8
    };
    const llm = mockClient([
      validResponse({
        risk: "medium",
        text: "First chunk.",
        areas: ["auth", "email"],
        focus: ["expiry"],
        tests: ["happy path"],
        findings: [duplicateFinding, duplicateFinding]
      }),
      validResponse({
        risk: "critical",
        text: "Second chunk.",
        areas: ["email", "db"],
        focus: ["expiry", "injection"],
        tests: ["edge cases"],
        findings: [
          { ...duplicateFinding, title: "  same   title " },
          secondFinding
        ]
      })
    ]);
    const cfg = config({ max_diff_chars: 250 });

    const result = await runCombinedReviewSkill(
      input({ files, commentableLines: lines, config: cfg }),
      llm
    );

    expect(llm.chat).toHaveBeenCalledTimes(2);
    const firstPrompt = (llm.chat.mock.calls[0]?.[0] as LLMRequest).messages[1]?.content;
    const secondPrompt = (llm.chat.mock.calls[1]?.[0] as LLMRequest).messages[1]?.content;
    expect(firstPrompt).toContain("Chunk:\n1 of 2");
    expect(secondPrompt).toContain("Chunk:\n2 of 2");
    expect(result.summary?.risk_level).toBe("critical");
    expect(result.summary?.text).toBe("First chunk. Second chunk.");
    expect(result.summary?.changed_areas).toEqual(["auth", "email", "db"]);
    expect(result.summary?.review_focus).toEqual(["expiry", "injection"]);
    expect(result.summary?.test_observations).toEqual(["happy path", "edge cases"]);
    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((finding) => finding.file)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("captures an LLM error and returns a fallback summary", async () => {
    const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() =>
      Promise.reject(new Error("connection refused"))
    );
    const llm: LLMClient = { chat };
    const result = await runCombinedReviewSkill(input(), llm);

    expect(result.errors).toContain("connection refused");
    expect(result.findings).toEqual([]);
    expect(result.summary?.risk_level).toBe("low");
    expect(result.summary?.text).toContain("could not complete");
  });

  it("continues with other chunks after one chunk fails", async () => {
    const files = [
      file({ path: "src/a.ts", patch: "@@ -1 +1 @@\n+" + "a".repeat(180) }),
      file({ path: "src/b.ts", patch: "@@ -1 +1 @@\n+" + "b".repeat(180) })
    ];
    const lines = [
      { file: "src/a.ts", line: 1, content: "a" },
      { file: "src/b.ts", line: 1, content: "b" }
    ];
    const chat = vi
      .fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>()
      .mockRejectedValueOnce(new Error("first chunk failed"))
      .mockResolvedValueOnce(response(validResponse({ findings: [] })));
    const cfg = config({ max_diff_chars: 250 });

    const result = await runCombinedReviewSkill(
      input({ files, commentableLines: lines, config: cfg }),
      { chat }
    );

    expect(result.errors).toContain("first chunk failed");
    expect(result.summary?.text).toBe("Adds token reset.");
    expect(result.findings).toEqual([]);
  });

  it("repairs malformed JSON within a chunk", async () => {
    const llm = mockClient(["{broken", validResponse()]);
    const cfg = config();
    const result = await runCombinedReviewSkill(input({ config: cfg }), llm);

    expect(llm.chat).toHaveBeenCalledTimes(2);
    expect(result.findings).toHaveLength(1);
  });

  it("uses response_format only when configured", async () => {
    const cfg = config();
    cfg.llm = { ...cfg.llm, response_format_json: false };
    const llm = mockClient([validResponse()]);

    await runCombinedReviewSkill(input({ config: cfg }), llm);

    const request = llm.chat.mock.calls[0]?.[0] as LLMRequest;
    expect(request.response_format).toBeUndefined();
  });

  it("exposes the combined review skill descriptor", async () => {
    const descriptor = (await import("./combinedReviewSkill.js")).combinedReviewSkill;
    expect(descriptor.name).toBe("combined_review");
    expect(descriptor.enabled).toBe(true);
    expect(typeof descriptor.run).toBe("function");
  });

  it("builds a client with defaults from createLLMClient", () => {
    const client = createLLMClient(config().llm);
    expect(client.defaults?.model).toBe("test-model");
  });
});
