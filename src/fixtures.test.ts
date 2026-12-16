import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "./config/loadConfig.js";
import { parseDiff } from "./diff/parseDiff.js";
import { detectPullRequestContext } from "./git/github/event.js";
import type { LLMClient } from "./llm/LLMClient.js";
import type { LLMRequest, NormalizedLLMResponse } from "./schemas/llm.js";
import { ChangedFileSchema, PullRequestContextSchema } from "./schemas/git.js";
import { parseOrRepairReviewResponse, ReviewResultSchema } from "./skills/prompts/index.js";

function fixture(name: string): string {
  return new URL(`../test/fixtures/${name}`, import.meta.url).pathname;
}

function fixtureText(name: string): string {
  return readFileSync(fixture(name), "utf-8");
}

function unusedLLM(): LLMClient {
  const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() =>
    Promise.reject(new Error("LLM must not be called"))
  );
  return { chat, defaults: { model: "test-model", temperature: 0.1, max_tokens: 2048 } };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("test fixtures", () => {
  it("parses the sample unified diff", () => {
    const hunks = parseDiff(fixtureText("sample.diff"));

    expect(hunks).toHaveLength(2);
    expect(hunks[0]?.file).toBe("src/auth/reset.ts");
    expect(hunks[0]?.lines.filter((line) => line.commentable).map((line) => line.content)).toEqual([
      "  const valid = token.length > 0;",
      "  return valid;"
    ]);
  });

  it("reads the GitHub pull request event payload", () => {
    expect(detectPullRequestContext({ GITHUB_EVENT_PATH: fixture("pr-event.json") })).toMatchObject({
      owner: "acme",
      repo: "api",
      number: 42,
      title: "Add password reset flow"
    });
  });

  it("matches the pull request context contract", () => {
    const parsed = PullRequestContextSchema.parse(
      JSON.parse(fixtureText("pr-context.json"))
    );

    expect(parsed.owner).toBe("acme");
    expect(parsed.number).toBe(42);
  });

  it("loads the sample config file", () => {
    const config = loadConfig(fixture("config.valid.yml"), {}, {});

    expect(config.llm.model).toBe("qwen2.5-coder-32b");
    expect(config.review.fail_on).toEqual(["critical"]);
    expect(config.comments.update_existing_summary).toBe(true);
  });

  it("parses a valid sample LLM review response", async () => {
    const result = await parseOrRepairReviewResponse(
      fixtureText("llm-response.json"),
      unusedLLM()
    );

    expect(result.summary.risk_level).toBe("high");
    expect(result.findings).toHaveLength(1);
    expect(ReviewResultSchema.safeParse(result).success).toBe(true);
  });

  it("falls back gracefully for an invalid sample LLM response", async () => {
    const result = await parseOrRepairReviewResponse(
      fixtureText("llm-response-invalid.txt"),
      unusedLLM(),
      { maxRepairAttempts: 0 }
    );

    expect(result.findings).toEqual([]);
    expect(result.summary.text).toContain("could not parse");
  });

  it("validates a changed file fixture shape", () => {
    const changed = ChangedFileSchema.parse({
      path: "src/auth/reset.ts",
      status: "modified",
      additions: 2,
      deletions: 1,
      changes: 3,
      patch: fixtureText("sample.diff").split("diff --git a/package-lock.json")[0]
    });

    expect(parseDiff(changed.patch ?? "").length).toBeGreaterThan(0);
  });
});
