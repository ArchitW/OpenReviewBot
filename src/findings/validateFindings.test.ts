import { describe, expect, it } from "vitest";
import type { CommentableLine } from "../schemas/diff.js";
import type { Finding } from "../schemas/findings.js";
import type { ReviewableFile } from "../schemas/git.js";
import { validateFindings, type ValidationContext } from "./validateFindings.js";

function changedFile(overrides: Partial<ReviewableFile> = {}): ReviewableFile {
  return {
    path: "src/auth/reset.ts",
    status: "modified",
    additions: 2,
    deletions: 0,
    changes: 2,
    patch: "@@ -1 +1,2 @@\n+line one\n+line two",
    reviewable: true,
    language: "TypeScript",
    isGenerated: false,
    isBinary: false,
    ...overrides
  };
}

function commentableLine(overrides: Partial<CommentableLine> = {}): CommentableLine {
  return { file: "src/auth/reset.ts", line: 42, content: "const token = getToken()", ...overrides };
}

function context(overrides: Partial<ValidationContext> = {}): ValidationContext {
  return {
    changedFiles: [changedFile()],
    commentableLines: [commentableLine()],
    minConfidence: 0.75,
    ...overrides
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    file: "src/auth/reset.ts",
    line: 42,
    severity: "high",
    category: "security",
    title: "Token expiry is not checked",
    message: "The token is used without checking expiry.",
    suggestion: "Check the token expiry.",
    confidence: 0.9,
    sourceSkill: "combined_review",
    ...overrides
  };
}

describe("validateFindings", () => {
  it("accepts a valid finding", () => {
    const [result] = validateFindings([finding()], context());

    expect(result).toMatchObject({
      valid: true,
      publishable: true,
      validationErrors: [],
      id: "orb_001"
    });
  });

  it("keeps an existing finding id", () => {
    const [result] = validateFindings([finding({ id: "custom" })], context());

    expect(result?.id).toBe("custom");
  });

  it("rejects a finding in an unknown file", () => {
    const [result] = validateFindings([finding({ file: "src/missing.ts" })], context());

    expect(result?.valid).toBe(false);
    expect(result?.publishable).toBe(false);
    expect(result?.validationErrors.join("\n")).toContain("not a changed file");
  });

  it("rejects a finding in a non-reviewable file", () => {
    const [result] = validateFindings(
      [finding()],
      context({ changedFiles: [changedFile({ reviewable: false, skipReason: "excluded" })] })
    );

    expect(result?.valid).toBe(false);
    expect(result?.validationErrors.join("\n")).toContain("not reviewable");
  });

  it("rejects a line that is not commentable", () => {
    const [result] = validateFindings([finding({ line: 99 })], context());

    expect(result?.valid).toBe(false);
    expect(result?.validationErrors.join("\n")).toContain("not a commentable changed line");
  });

  it("rejects a finding below min_confidence", () => {
    const [result] = validateFindings([finding({ confidence: 0.5 })], context());

    expect(result?.valid).toBe(false);
    expect(result?.publishable).toBe(false);
    expect(result?.validationErrors.join("\n")).toContain("below the minimum");
  });

  it("accepts a finding exactly at min_confidence", () => {
    const [result] = validateFindings([finding({ confidence: 0.75 })], context());

    expect(result?.valid).toBe(true);
    expect(result?.publishable).toBe(true);
  });

  it("rejects invalid severity and category enums", () => {
    const bad = {
      ...finding(),
      severity: "extreme",
      category: "style"
    } as unknown as Finding;
    const [result] = validateFindings([bad], context());

    expect(result?.valid).toBe(false);
    const errors = result?.validationErrors.join("\n") ?? "";
    expect(errors).toContain("severity");
    expect(errors).toContain("category");
  });

  it("rejects empty title and message", () => {
    const [result] = validateFindings([finding({ title: "", message: "" })], context());

    expect(result?.valid).toBe(false);
    expect(result?.validationErrors.join("\n")).toContain("title");
    expect(result?.validationErrors.join("\n")).toContain("message");
  });

  it("marks duplicate fingerprints as invalid", () => {
    const results = validateFindings(
      [finding(), finding({ title: "  token   EXPIRY is not checked " })],
      context()
    );

    expect(results[0]?.valid).toBe(true);
    expect(results[1]?.valid).toBe(false);
    expect(results[1]?.validationErrors.join("\n")).toContain("Duplicate finding fingerprint");
  });

  it("keeps distinct fingerprints valid", () => {
    const results = validateFindings(
      [finding(), finding({ line: 43 })],
      context({
        commentableLines: [commentableLine(), commentableLine({ line: 43 })]
      })
    );

    expect(results[0]?.valid).toBe(true);
    expect(results[1]?.valid).toBe(true);
  });

  it("rejects a redacted secret finding outside security", () => {
    const [result] = validateFindings(
      [finding({ category: "bug" })],
      context({
        commentableLines: [commentableLine({ content: "const token = [REDACTED_SECRET]" })]
      })
    );

    expect(result?.valid).toBe(false);
    expect(result?.validationErrors.join("\n")).toContain("redacted secret");
  });

  it("allows a redacted secret finding in security", () => {
    const [result] = validateFindings(
      [finding({ category: "security" })],
      context({
        commentableLines: [commentableLine({ content: "const token = [REDACTED_SECRET]" })]
      })
    );

    expect(result?.valid).toBe(true);
  });
});
