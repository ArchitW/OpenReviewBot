import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../schemas/config.js";
import type { CommentableLine } from "../../schemas/diff.js";
import type { PullRequestContext, ReviewableFile } from "../../schemas/git.js";
import { buildBaseSystemPrompt, PROMPT_VERSION } from "./base.js";
import {
  buildCombinedReviewPrompt,
  buildCombinedUserPrompt,
  getEnabledCategories,
  type PromptBuildInput
} from "./combinedReview.js";

const PR: PullRequestContext = {
  provider: "github",
  owner: "acme",
  repo: "api",
  number: 42,
  title: "Add password reset flow",
  body: "Resets passwords by email.",
  baseSha: "abc",
  headSha: "def",
  author: "dev"
};

const FILES: ReviewableFile[] = [
  {
    path: "src/auth/reset.ts",
    status: "modified",
    additions: 40,
    deletions: 8,
    changes: 48,
    patch: "@@ -1 +1 @@",
    reviewable: true,
    language: "TypeScript",
    isGenerated: false,
    isBinary: false
  }
];

const LINES: CommentableLine[] = [
  { file: "src/auth/reset.ts", line: 42, content: "const token = await getToken(req.body.token)" },
  { file: "src/auth/reset.ts", line: 44, content: "await resetPassword(user.id, password)" }
];

function input(overrides: Partial<PromptBuildInput> = {}): PromptBuildInput {
  return {
    pr: PR,
    files: FILES,
    commentableLines: LINES,
    diffText: "@@ -20,6 +20,9 @@\n+new line",
    enabledCategories: ["bug", "security"],
    ...overrides
  };
}

describe("prompt templates", () => {
  it("returns the versioned base system prompt", () => {
    const prompt = buildBaseSystemPrompt();

    expect(PROMPT_VERSION).toBe("combined-review-v0.1");
    expect(prompt).toContain("You are OpenReviewBot");
    expect(prompt).toContain("Return only valid JSON");
    expect(prompt).toContain("Every finding must refer to a changed line");
  });

  it("builds the combined prompt with system and user parts", () => {
    const prompt = buildCombinedReviewPrompt(input());

    expect(prompt.system).toBe(buildBaseSystemPrompt());
    expect(prompt.user).toContain("Review this pull request diff.");
  });

  it("includes PR metadata, changed files, commentable lines, and diff", () => {
    const user = buildCombinedUserPrompt(input());

    expect(user).toContain("PR Title:\nAdd password reset flow");
    expect(user).toContain("PR Description:\nResets passwords by email.");
    expect(user).toContain("Changed Files:\n- src/auth/reset.ts | modified | +40 -8 | TypeScript");
    expect(user).toContain("Commentable Lines:\nFile: src/auth/reset.ts");
    expect(user).toContain("42: const token = await getToken(req.body.token)");
    expect(user).toContain("Unified Diff:\n```diff\n@@ -20,6 +20,9 @@\n+new line\n```");
  });

  it("includes the enabled categories", () => {
    const user = buildCombinedUserPrompt(input({ enabledCategories: ["bug", "test"] }));

    expect(user).toContain("Enabled review categories:\nbug, test");
  });

  it("includes finding rules, severity guidance, category guidance, and output schema", () => {
    const user = buildCombinedUserPrompt(input());

    expect(user).toContain("Finding rules:");
    expect(user).toContain("Severity guidance:");
    expect(user).toContain("Category guidance:");
    expect(user).toContain("Return only valid JSON in this exact shape:");
    expect(user).toContain('"risk_level": "low|medium|high|critical"');
    expect(user).toContain('"findings": [');
  });

  it("includes chunk metadata when present", () => {
    const user = buildCombinedUserPrompt(input({ chunk: { index: 2, total: 5 } }));

    expect(user).toContain("Chunk:\n2 of 5");
    expect(user).toContain("This is a partial diff.");
  });

  it("handles empty files and commentable lines", () => {
    const user = buildCombinedUserPrompt(
      input({ files: [], commentableLines: [], pr: { ...PR, body: null } })
    );

    expect(user).toContain("Changed Files:\n(none)");
    expect(user).toContain("Commentable Lines:\n(none)");
    expect(user).toContain("PR Description:\n");
  });

  it("groups commentable lines by file", () => {
    const user = buildCombinedUserPrompt(
      input({
        commentableLines: [
          { file: "src/a.ts", line: 1, content: "one" },
          { file: "src/b.ts", line: 2, content: "two" },
          { file: "src/a.ts", line: 3, content: "three" }
        ]
      })
    );

    expect(user).toContain("File: src/a.ts\n1: one\n3: three\n\nFile: src/b.ts\n2: two");
  });

  it("maps enabled skills to categories", () => {
    expect(getEnabledCategories(DEFAULT_CONFIG.skills)).toEqual([
      "bug",
      "security",
      "test",
      "quality"
    ]);
    expect(
      getEnabledCategories({
        ...DEFAULT_CONFIG.skills,
        security: false,
        performance: true,
        documentation: true
      })
    ).toEqual(["bug", "test", "performance", "quality", "docs"]);
  });
});
