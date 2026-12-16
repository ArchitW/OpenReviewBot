import { describe, expect, it, vi } from "vitest";
import type { GitProvider } from "../git/GitProvider.js";
import { GitProviderError } from "../git/errors.js";
import { DEFAULT_CONFIG, type OpenReviewBotConfig } from "../schemas/config.js";
import type { InlineComment, PublishedComment, SummaryComment } from "../schemas/comments.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import type { PullRequestContext } from "../schemas/git.js";
import type { ReviewSummary } from "../schemas/reports.js";
import {
  formatInlineComment,
  formatSummaryComment,
  postInlineComments,
  publishInlineComments,
  upsertSummaryComment,
  type SummaryCommentInput
} from "./publishReview.js";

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

const SUMMARY: ReviewSummary = {
  risk_level: "medium",
  text: "This PR adds password reset.",
  changed_areas: ["auth", "email"],
  review_focus: ["token expiry"],
  test_observations: ["expiry tests are missing"]
};

const FINDING: ValidatedFinding = {
  id: "orb_001",
  file: "src/auth/reset.ts",
  line: 42,
  severity: "high",
  category: "security",
  title: "Token expiry is not checked",
  message: "The expiry is not validated.",
  suggestion: "Check expiry.",
  confidence: 0.91,
  sourceSkill: "combined_review",
  valid: true,
  validationErrors: [],
  publishable: true
};

function config(overrides: Partial<OpenReviewBotConfig["comments"]> = {}): OpenReviewBotConfig {
  return {
    ...DEFAULT_CONFIG,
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
    review: { ...DEFAULT_CONFIG.review },
    skills: { ...DEFAULT_CONFIG.skills },
    paths: { ...DEFAULT_CONFIG.paths },
    comments: { ...DEFAULT_CONFIG.comments, ...overrides },
    privacy: { ...DEFAULT_CONFIG.privacy }
  };
}

function input(overrides: Partial<SummaryCommentInput> = {}): SummaryCommentInput {
  return {
    summary: SUMMARY,
    model: "qwen2.5-coder",
    filesReviewed: 4,
    findings: [FINDING],
    skippedFiles: [{ path: "package-lock.json", reason: "Excluded by path rule." }],
    ...overrides
  };
}

function fakeProvider(
  comment: PublishedComment | Error = { id: 77, type: "summary" }
): GitProvider & { postSummaryComment: ReturnType<typeof vi.fn> } {
  const postSummaryComment = vi.fn<
    (summary: SummaryComment, options?: { updateExisting?: boolean }) => Promise<PublishedComment>
  >(() => (comment instanceof Error ? Promise.reject(comment) : Promise.resolve(comment)));
  return {
    postSummaryComment,
    postInlineComments: vi.fn(),
    getPullRequestContext: vi.fn(),
    getChangedFiles: vi.fn(),
    setCheckStatus: vi.fn()
  };
}

describe("formatSummaryComment", () => {
  it("includes the marker and all required sections", () => {
    const comment = formatSummaryComment(input(), config());

    expect(comment.marker).toBe("<!-- openreviewbot-summary -->");
    expect(comment.body.startsWith("<!-- openreviewbot-summary -->")).toBe(true);
    expect(comment.body).toContain("**Risk level:** Medium");
    expect(comment.body).toContain("**Model:** qwen2.5-coder");
    expect(comment.body).toContain("**Files reviewed:** 4");
    expect(comment.body).toContain("**Findings:** 1");
    expect(comment.body).toContain("### Summary\nThis PR adds password reset.");
    expect(comment.body).toContain("### Changed areas\n- auth\n- email");
    expect(comment.body).toContain("### Recommended reviewer focus\n- token expiry");
    expect(comment.body).toContain("### Test observations\n- expiry tests are missing");
    expect(comment.body).toContain("| High | Security | `src/auth/reset.ts` | 42 | 0.91 | Token expiry is not checked |");
    expect(comment.body).toContain("### Skipped files\n- package-lock.json: Excluded by path rule.");
  });

  it("uses the no-findings message", () => {
    const comment = formatSummaryComment(input({ findings: [] }), config());

    expect(comment.body).toContain("No high-confidence actionable findings were found");
  });

  it("omits model and confidence when disabled", () => {
    const comment = formatSummaryComment(
      input(),
      config({ include_model_name: false, include_confidence: false })
    );

    expect(comment.body).not.toContain("**Model:**");
    expect(comment.body).not.toContain("Confidence");
    expect(comment.body).not.toContain("0.91");
  });

  it("handles empty list sections and skipped files", () => {
    const comment = formatSummaryComment(
      input({
        summary: {
          risk_level: "low",
          text: "No issues.",
          changed_areas: [],
          review_focus: [],
          test_observations: []
        },
        skippedFiles: []
      }),
      config()
    );

    expect(comment.body).toContain("### Changed areas\n- None");
    expect(comment.body).toContain("### Skipped files\nNone");
  });

  it("includes failed findings in the table", () => {
    const failed = { ...FINDING, id: "orb_002", title: "Failed to post" };
    const comment = formatSummaryComment(input({ failedFindings: [failed] }), config());

    expect(comment.body).toContain("Failed to post (not published)");
    expect(comment.body).toContain("**Findings:** 2");
  });
});

describe("upsertSummaryComment", () => {
  it("creates a new summary comment through the provider", async () => {
    const provider = fakeProvider({ id: 77, type: "summary", url: "https://github.com/acme/api/pull/42#issuecomment-77" });

    const published = await upsertSummaryComment(PR, input(), config(), provider);

    expect(published).toMatchObject({ id: 77, type: "summary" });
    expect(provider.postSummaryComment).toHaveBeenCalledTimes(1);
    const [comment, options] = provider.postSummaryComment.mock.calls[0] as [SummaryComment, { updateExisting: boolean }];
    expect(comment.body).toContain("<!-- openreviewbot-summary -->");
    expect(options.updateExisting).toBe(true);
  });

  it("passes updateExisting false when update_existing_summary is false", async () => {
    const provider = fakeProvider({ id: 78, type: "summary" });

    await upsertSummaryComment(PR, input(), config({ update_existing_summary: false }), provider);

    const [, options] = provider.postSummaryComment.mock.calls[0] as [SummaryComment, { updateExisting: boolean }];
    expect(options.updateExisting).toBe(false);
  });

  it("propagates a structured provider error", async () => {
    const error = new GitProviderError({
      code: "GITHUB_SUMMARY_POST_FAILED",
      message: "Cannot post summary",
      stage: "git_provider",
      recoverable: true
    });
    const provider = fakeProvider(error);

    await expect(upsertSummaryComment(PR, input(), config(), provider)).rejects.toBe(error);
  });

  it("requires GITHUB_TOKEN when no provider is supplied", async () => {
    const previous = process.env["GITHUB_TOKEN"];
    delete process.env["GITHUB_TOKEN"];
    try {
      await expect(upsertSummaryComment(PR, input(), config())).rejects.toThrow("GITHUB_TOKEN");
    } finally {
      if (previous !== undefined) {
        process.env["GITHUB_TOKEN"] = previous;
      }
    }
  });
});

function fakeInlineProvider(
  failFindingIds: string[] = []
): GitProvider & { postInlineComments: ReturnType<typeof vi.fn> } {
  let nextId = 100;
  const postInlineComments = vi.fn<
    (comments: InlineComment[]) => Promise<PublishedComment[]>
  >((comments) => {
    const results: PublishedComment[] = [];
    for (const comment of comments) {
      if (comment.findingId !== undefined && failFindingIds.includes(comment.findingId)) {
        return Promise.reject(new Error(`failed to post ${comment.findingId}`));
      }
      nextId += 1;
      results.push({
        id: nextId,
        type: "inline",
        file: comment.file,
        line: comment.line,
        findingId: comment.findingId,
        url: `https://github.com/acme/api/pull/42#discussion_r${nextId}`
      });
    }
    return Promise.resolve(results);
  });

  return {
    getPullRequestContext: vi.fn(),
    getChangedFiles: vi.fn(),
    postSummaryComment: vi.fn(),
    postInlineComments,
    setCheckStatus: vi.fn()
  };
}

const SECOND_FINDING: ValidatedFinding = {
  ...FINDING,
  id: "orb_002",
  line: 50,
  severity: "medium",
  category: "bug",
  title: "Missing null check",
  message: "The value can be null.",
  suggestion: "Add a null check.",
  confidence: 0.8
};

describe("formatInlineComment", () => {
  it("formats the finding using the inline comment contract", () => {
    const body = formatInlineComment(FINDING, config());

    expect(body).toBe(
      [
        "**OpenReviewBot finding — Security / High**",
        "",
        "The expiry is not validated.",
        "",
        "**Suggestion:** Check expiry.",
        "",
        "Confidence: 0.91"
      ].join("\n")
    );
  });

  it("uses title-case categories and severities", () => {
    const body = formatInlineComment(SECOND_FINDING, config());

    expect(body.startsWith("**OpenReviewBot finding — Bug / Medium**")).toBe(true);
  });

  it("omits suggestion when it is empty or missing", () => {
    const body = formatInlineComment({ ...FINDING, suggestion: undefined }, config());

    expect(body).not.toContain("**Suggestion:**");
    expect(body).toContain("Confidence: 0.91");
  });

  it("omits confidence when include_confidence is false", () => {
    const body = formatInlineComment(FINDING, config({ include_confidence: false }));

    expect(body).not.toContain("Confidence:");
  });
});

describe("publishInlineComments and postInlineComments", () => {
  it("posts each publishable finding as a RIGHT-side comment", async () => {
    const provider = fakeInlineProvider();

    const published = await postInlineComments(PR, [FINDING, SECOND_FINDING], config(), provider);

    expect(published).toHaveLength(2);
    expect(provider.postInlineComments).toHaveBeenCalledTimes(2);
    const firstComments = provider.postInlineComments.mock.calls[0]?.[0] as InlineComment[];
    expect(firstComments).toHaveLength(1);
    expect(firstComments[0]).toMatchObject({
      file: "src/auth/reset.ts",
      line: 42,
      side: "RIGHT",
      findingId: "orb_001"
    });
    expect(firstComments[0]?.body).toContain("**OpenReviewBot finding — Security / High**");
    expect(published[0]).toMatchObject({
      type: "inline",
      file: "src/auth/reset.ts",
      line: 42,
      findingId: "orb_001"
    });
    expect(published[0]?.url).toContain("discussion_r");
  });

  it("skips findings that are not publishable", async () => {
    const provider = fakeInlineProvider();
    const invalid = { ...SECOND_FINDING, valid: false, publishable: false };

    const published = await postInlineComments(PR, [FINDING, invalid], config(), provider);

    expect(published).toHaveLength(1);
    expect(provider.postInlineComments).toHaveBeenCalledTimes(1);
  });

  it("returns no comments and skips the provider when there are no publishable findings", async () => {
    const provider = fakeInlineProvider();

    const published = await postInlineComments(PR, [], config(), provider);

    expect(published).toEqual([]);
    expect(provider.postInlineComments).not.toHaveBeenCalled();
  });

  it("returns no comments when inline comments are disabled", async () => {
    const provider = fakeInlineProvider();

    const published = await postInlineComments(
      PR,
      [FINDING],
      config({ inline: false }),
      provider
    );

    expect(published).toEqual([]);
    expect(provider.postInlineComments).not.toHaveBeenCalled();
  });

  it("continues with other findings when one API call fails", async () => {
    const provider = fakeInlineProvider(["orb_001"]);

    const result = await publishInlineComments(
      PR,
      [FINDING, SECOND_FINDING],
      config(),
      provider
    );

    expect(provider.postInlineComments).toHaveBeenCalledTimes(2);
    expect(result.published).toHaveLength(1);
    expect(result.published[0]?.findingId).toBe("orb_002");
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.finding.id).toBe("orb_001");
  });

  it("returns only published comments from postInlineComments when one fails", async () => {
    const provider = fakeInlineProvider(["orb_002"]);

    const published = await postInlineComments(PR, [FINDING, SECOND_FINDING], config(), provider);

    expect(published.map((comment) => comment.findingId)).toEqual(["orb_001"]);
  });

  it("requires GITHUB_TOKEN when inline comments exist and no provider is supplied", async () => {
    const previous = process.env["GITHUB_TOKEN"];
    delete process.env["GITHUB_TOKEN"];
    try {
      await expect(postInlineComments(PR, [FINDING], config())).rejects.toThrow("GITHUB_TOKEN");
    } finally {
      if (previous !== undefined) {
        process.env["GITHUB_TOKEN"] = previous;
      }
    }
  });
});
