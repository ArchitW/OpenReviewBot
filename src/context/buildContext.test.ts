import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type OpenReviewBotConfig } from "../schemas/config.js";
import type { CommentableLine } from "../schemas/diff.js";
import type { PullRequestContext, ReviewableFile } from "../schemas/git.js";
import { buildReviewContext } from "./buildContext.js";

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

function config(overrides: Partial<OpenReviewBotConfig["review"]> = {}): OpenReviewBotConfig {
  return {
    ...DEFAULT_CONFIG,
    llm: { provider: "openai-compatible", base_url: "https://llm.local/v1", model: "model" },
    ...DEFAULT_CONFIG,
    review: { ...DEFAULT_CONFIG.review, ...overrides },
    paths: DEFAULT_CONFIG.paths,
    skills: DEFAULT_CONFIG.skills,
    comments: DEFAULT_CONFIG.comments,
    privacy: DEFAULT_CONFIG.privacy
  } as OpenReviewBotConfig;
}

function file(overrides: Partial<ReviewableFile> = {}): ReviewableFile {
  return {
    path: "src/a.ts",
    status: "modified",
    additions: 3,
    deletions: 1,
    changes: 4,
    patch: "@@ -1,2 +1,3 @@\n+new line",
    reviewable: true,
    language: "TypeScript",
    isGenerated: false,
    isBinary: false,
    ...overrides
  };
}

function line(overrides: Partial<CommentableLine> = {}): CommentableLine {
  return { file: "src/a.ts", line: 2, content: "new line", ...overrides };
}

describe("buildReviewContext", () => {
  it("builds a single chunk for a small PR", () => {
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: [file()],
      commentableLines: [line()],
      config: config()
    });

    expect(context.chunked).toBe(false);
    expect(context.chunks).toHaveLength(1);
    expect(context.chunks[0]).toMatchObject({ index: 1, total: 1 });
    expect(context.diffText).toContain("File: src/a.ts");
    expect(context.diffText).toContain("Status: modified");
    expect(context.diffText).toContain("```diff");
    expect(context.diffText).toContain("@@ -1,2 +1,3 @@");
    expect(context.changedFilesList).toBe("- src/a.ts | modified | +3 -1 | TypeScript");
    expect(context.commentableLines).toEqual([line()]);
  });

  it("keeps input file and line order", () => {
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: [file({ path: "b.ts" }), file({ path: "a.ts" })],
      commentableLines: [line({ file: "b.ts" }), line({ file: "a.ts" })],
      config: config()
    });

    expect(context.changedFilesList.indexOf("b.ts")).toBeLessThan(
      context.changedFilesList.indexOf("a.ts")
    );
    expect(context.diffText.indexOf("File: b.ts")).toBeLessThan(
      context.diffText.indexOf("File: a.ts")
    );
  });

  it("splits a large PR into chunks under max_diff_chars", () => {
    const files = Array.from({ length: 5 }, (_, index) =>
      file({
        path: `src/file${index}.ts`,
        patch: `@@ -1 +1 @@\n+${"x".repeat(120)}`
      })
    );
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: files,
      commentableLines: files.map((entry, index) =>
        line({ file: entry.path, line: index + 1, content: "value" })
      ),
      config: config({ max_diff_chars: 300 })
    });

    expect(context.chunked).toBe(true);
    expect(context.chunks.length).toBeGreaterThan(1);
    expect(context.chunks.every((chunk) => chunk.diffText.length <= 300)).toBe(true);
    expect(context.diffText.length).toBeLessThanOrEqual(300);
    expect(context.chunks.map((chunk) => chunk.index)).toEqual(
      context.chunks.map((_chunk, index) => index + 1)
    );
    expect(context.chunks.every((chunk) => chunk.total === context.chunks.length)).toBe(true);
    const chunkedFiles = context.chunks.flatMap((chunk) => chunk.files.map((entry) => entry.path));
    expect(chunkedFiles).toEqual(files.map((entry) => entry.path));
  });

  it("keeps commentable lines with their chunk", () => {
    const files = [
      file({ path: "src/a.ts", patch: `@@ -1 +1 @@\n+${"a".repeat(200)}` }),
      file({ path: "src/b.ts", patch: `@@ -1 +1 @@\n+${"b".repeat(200)}` })
    ];
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: files,
      commentableLines: [
        line({ file: "src/a.ts", line: 1, content: "a" }),
        line({ file: "src/b.ts", line: 1, content: "b" })
      ],
      config: config({ max_diff_chars: 250 })
    });

    expect(context.chunks).toHaveLength(2);
    expect(context.chunks[0]?.commentableLines.map((entry) => entry.file)).toEqual(["src/a.ts"]);
    expect(context.chunks[1]?.commentableLines.map((entry) => entry.file)).toEqual(["src/b.ts"]);
  });

  it("truncates a single file that exceeds max_diff_chars", () => {
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: [file({ patch: `@@ -1 +1 @@\n+${"z".repeat(500)}` })],
      commentableLines: [line()],
      config: config({ max_diff_chars: 100 })
    });

    expect(context.chunks).toHaveLength(1);
    expect(context.chunks[0]?.diffText.length).toBeLessThanOrEqual(100);
    expect(context.diffText.length).toBeLessThanOrEqual(100);
  });

  it("applies secret redaction to diff text and commentable lines", () => {
    const token = "gh" + "p_1234567890abcdefghijklmnopqrstuvwxyz";
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: [file({ patch: `@@ -1 +1 @@\n+const token = ${token}` })],
      commentableLines: [line({ content: `const token = ${token}` })],
      config: config()
    });

    expect(context.diffText).not.toContain(token);
    expect(context.diffText).toContain("[REDACTED_SECRET]");
    expect(context.commentableLines[0]?.content).not.toContain(token);
    expect(context.chunks[0]?.diffText).not.toContain(token);
  });

  it("does not redact when privacy.redact_secrets is false", () => {
    const token = "gh" + "p_1234567890abcdefghijklmnopqrstuvwxyz";
    const cfg = config();
    cfg.privacy = { ...cfg.privacy, redact_secrets: false };
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: [file({ patch: `@@ -1 +1 @@\n+const token = ${token}` })],
      commentableLines: [line({ content: `const token = ${token}` })],
      config: cfg
    });

    expect(context.diffText).toContain(token);
  });

  it("handles an empty reviewable file list", () => {
    const context = buildReviewContext({
      pr: PR,
      reviewableFiles: [],
      commentableLines: [],
      config: config()
    });

    expect(context.diffText).toBe("");
    expect(context.chunks).toHaveLength(1);
    expect(context.changedFilesList).toBe("");
  });
});
