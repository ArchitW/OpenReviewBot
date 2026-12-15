import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GitProviderError } from "../errors.js";
import { GitHubProvider, type GitHubRestClient } from "./GitHubProvider.js";

function fakeClient(): GitHubRestClient {
  return {
    pulls: {
      get: vi.fn(),
      listFiles: vi.fn(),
      createReviewComment: vi.fn()
    },
    issues: {
      listComments: vi.fn(),
      createComment: vi.fn(),
      updateComment: vi.fn()
    },
    checks: {
      create: vi.fn()
    }
  };
}

function provider(
  client: GitHubRestClient,
  prNumber = 42,
  env: Record<string, string | undefined> = {}
): GitHubProvider {
  return new GitHubProvider({
    token: "test-token",
    owner: "acme",
    repo: "api",
    prNumber,
    client,
    env
  });
}

function writeEventPayload(payload: unknown): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "openreviewbot-provider-event-"));
  const path = join(dir, "event.json");
  writeFileSync(path, JSON.stringify(payload), "utf-8");
  return { dir, path };
}

function pullRequestPayload(): Record<string, unknown> {
  return {
    number: 42,
    title: "Add password reset flow",
    body: "Adds the endpoint.",
    base: { sha: "base123" },
    head: { sha: "head456" },
    user: { login: "dev-user" },
    html_url: "https://github.com/acme/api/pull/42"
  };
}

describe("GitHubProvider.getPullRequestContext", () => {
  it("maps the GitHub response to the contract", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockResolvedValue({ data: pullRequestPayload() });

    const context = await provider(client).getPullRequestContext();

    expect(context).toEqual({
      provider: "github",
      owner: "acme",
      repo: "api",
      number: 42,
      title: "Add password reset flow",
      body: "Adds the endpoint.",
      baseSha: "base123",
      headSha: "head456",
      author: "dev-user",
      url: "https://github.com/acme/api/pull/42"
    });
    expect(client.pulls.get).toHaveBeenCalledWith({ owner: "acme", repo: "api", pull_number: 42 });
  });

  it("turns a not-found failure into a non-recoverable provider error", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockRejectedValue(
      Object.assign(new Error("Not Found"), { status: 404 })
    );

    const error = await provider(client)
      .getPullRequestContext()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GitProviderError);
    const detail = (error as GitProviderError).detail;
    expect(detail.code).toBe("GITHUB_PR_CONTEXT_FAILED");
    expect(detail.stage).toBe("git_provider");
    expect(detail.recoverable).toBe(false);
    expect(detail.message).toContain("Not Found");
  });

  it("marks a server failure as recoverable", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockRejectedValue(
      Object.assign(new Error("Server Error"), { status: 502 })
    );

    const error = (await provider(client)
      .getPullRequestContext()
      .catch((e: unknown) => e)) as GitProviderError;

    expect(error.detail.recoverable).toBe(true);
    expect(error.detail.details).toEqual({ status: 502 });
  });

  it("uses the GitHub Actions event payload when it matches the target", async () => {
    const client = fakeClient();
    const { dir, path } = writeEventPayload({
      pull_request: {
        number: 42,
        title: "From the event",
        body: "Body",
        base: { sha: "event-base" },
        head: { sha: "event-head" },
        user: { login: "event-user" }
      },
      repository: { full_name: "acme/api" }
    });

    try {
      const context = await provider(client, 42, { GITHUB_EVENT_PATH: path }).getPullRequestContext();

      expect(context.title).toBe("From the event");
      expect(context.headSha).toBe("event-head");
      expect(client.pulls.get).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to the API when the event targets another pull request", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockResolvedValue({ data: pullRequestPayload() });
    const { dir, path } = writeEventPayload({
      pull_request: {
        number: 7,
        title: "Another PR",
        base: { sha: "x" },
        head: { sha: "y" },
        user: { login: "other" }
      },
      repository: { full_name: "acme/api" }
    });

    try {
      const context = await provider(client, 42, { GITHUB_EVENT_PATH: path }).getPullRequestContext();

      expect(client.pulls.get).toHaveBeenCalledTimes(1);
      expect(context.number).toBe(42);
      expect(context.title).toBe("Add password reset flow");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a response that does not match the contract", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockResolvedValue({ data: { number: "42" } });

    const error = (await provider(client)
      .getPullRequestContext()
      .catch((e: unknown) => e)) as GitProviderError;

    expect(error.detail.code).toBe("GITHUB_INVALID_RESPONSE");
  });
});

describe("GitHubProvider.getChangedFiles", () => {
  it("maps files and keeps a missing patch undefined", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.listFiles).mockResolvedValue({
      data: [
        {
          filename: "src/auth/reset.ts",
          status: "modified",
          additions: 40,
          deletions: 8,
          changes: 48,
          patch: "@@ -10,6 +10,7 @@",
          raw_url: "https://raw.example.com/1",
          blob_url: "https://blob.example.com/1"
        },
        {
          filename: "package-lock.json",
          status: "modified",
          additions: 1200,
          deletions: 900,
          changes: 2100
        }
      ]
    });

    const files = await provider(client).getChangedFiles(42);

    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      path: "src/auth/reset.ts",
      status: "modified",
      additions: 40,
      deletions: 8,
      changes: 48,
      patch: "@@ -10,6 +10,7 @@"
    });
    expect(files[0]?.rawUrl).toBe("https://raw.example.com/1");
    expect(files[0]?.blobUrl).toBe("https://blob.example.com/1");
    expect(files[1]?.patch).toBeUndefined();
    expect(files[1]?.path).toBe("package-lock.json");
  });

  it("treats a null patch as missing", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.listFiles).mockResolvedValue({
      data: [{ filename: "image.png", status: "added", additions: 0, deletions: 0, changes: 0, patch: null }]
    });

    const files = await provider(client).getChangedFiles(42);

    expect(files[0]?.patch).toBeUndefined();
  });

  it("requests the next page until a short page arrives", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.listFiles).mockImplementation((params) => {
      if (params.page === 1) {
        return Promise.resolve({
          data: Array.from({ length: 100 }, (_value, index) => ({
            filename: `file-${index}.ts`,
            status: "added",
            additions: 1,
            deletions: 0,
            changes: 1
          }))
        });
      }
      return Promise.resolve({
        data: [
          { filename: "last-a.ts", status: "added", additions: 1, deletions: 0, changes: 1 },
          { filename: "last-b.ts", status: "added", additions: 1, deletions: 0, changes: 1 }
        ]
      });
    });

    const files = await provider(client).getChangedFiles(42);

    expect(files).toHaveLength(102);
    expect(client.pulls.listFiles).toHaveBeenCalledTimes(2);
  });

  it("rejects an unknown file status", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.listFiles).mockResolvedValue({
      data: [{ filename: "a.ts", status: "restored", additions: 1, deletions: 0, changes: 1 }]
    });

    const error = (await provider(client)
      .getChangedFiles(42)
      .catch((e: unknown) => e)) as GitProviderError;

    expect(error.detail.code).toBe("GITHUB_INVALID_RESPONSE");
  });
});

describe("GitHubProvider.postSummaryComment", () => {
  const comment = { marker: "<!-- openreviewbot-summary -->", body: "<!-- openreviewbot-summary -->\nSummary" };

  it("creates the comment when no marker exists", async () => {
    const client = fakeClient();
    vi.mocked(client.issues.listComments).mockResolvedValue({
      data: [{ id: 1, body: "unrelated comment" }]
    });
    vi.mocked(client.issues.createComment).mockResolvedValue({
      data: { id: 77, html_url: "https://github.com/acme/api/pull/42#issuecomment-77" }
    });

    const published = await provider(client).postSummaryComment(comment);

    expect(client.issues.createComment).toHaveBeenCalledWith({
      owner: "acme",
      repo: "api",
      issue_number: 42,
      body: comment.body
    });
    expect(published).toMatchObject({
      id: 77,
      type: "summary",
      url: "https://github.com/acme/api/pull/42#issuecomment-77"
    });
  });

  it("updates the comment that holds the marker", async () => {
    const client = fakeClient();
    vi.mocked(client.issues.listComments).mockResolvedValue({
      data: [{ id: 55, body: "<!-- openreviewbot-summary --> old" }]
    });
    vi.mocked(client.issues.updateComment).mockResolvedValue({ data: { id: 55 } });

    const published = await provider(client).postSummaryComment(comment);

    expect(client.issues.updateComment).toHaveBeenCalledWith({
      owner: "acme",
      repo: "api",
      comment_id: 55,
      body: comment.body
    });
    expect(client.issues.createComment).not.toHaveBeenCalled();
    expect(published.id).toBe(55);
  });
});

describe("GitHubProvider.postInlineComments", () => {
  it("posts each comment with the head SHA and the right side", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockResolvedValue({ data: pullRequestPayload() });
    vi.mocked(client.pulls.createReviewComment).mockResolvedValue({ data: { id: 9 } });

    const published = await provider(client).postInlineComments([
      { file: "src/a.ts", line: 3, body: "first", side: "RIGHT" },
      { file: "src/b.ts", line: 7, body: "second", side: "RIGHT", findingId: "orb_002" }
    ]);

    expect(client.pulls.createReviewComment).toHaveBeenCalledTimes(2);
    expect(client.pulls.createReviewComment).toHaveBeenNthCalledWith(1, {
      owner: "acme",
      repo: "api",
      pull_number: 42,
      body: "first",
      commit_id: "head456",
      path: "src/a.ts",
      line: 3,
      side: "RIGHT"
    });
    expect(published).toHaveLength(2);
    expect(published[1]).toMatchObject({ type: "inline", file: "src/b.ts", line: 7, findingId: "orb_002" });
  });

  it("does nothing for an empty list", async () => {
    const client = fakeClient();

    expect(await provider(client).postInlineComments([])).toEqual([]);
    expect(client.pulls.get).not.toHaveBeenCalled();
  });
});

describe("GitHubProvider.setCheckStatus", () => {
  it("creates a check run with the head SHA", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockResolvedValue({ data: pullRequestPayload() });
    vi.mocked(client.checks.create).mockResolvedValue({ data: {} });

    await provider(client).setCheckStatus({
      status: "completed",
      conclusion: "neutral",
      title: "OpenReviewBot",
      summary: "2 findings"
    });

    expect(client.checks.create).toHaveBeenCalledWith({
      owner: "acme",
      repo: "api",
      name: "OpenReviewBot",
      head_sha: "head456",
      status: "completed",
      conclusion: "neutral",
      output: { title: "OpenReviewBot", summary: "2 findings" }
    });
  });

  it("omits the conclusion while the check runs", async () => {
    const client = fakeClient();
    vi.mocked(client.pulls.get).mockResolvedValue({ data: pullRequestPayload() });
    vi.mocked(client.checks.create).mockResolvedValue({ data: {} });

    await provider(client).setCheckStatus({
      status: "in_progress",
      title: "OpenReviewBot",
      summary: "Reviewing"
    });

    expect(client.checks.create).toHaveBeenCalledWith({
      owner: "acme",
      repo: "api",
      name: "OpenReviewBot",
      head_sha: "head456",
      status: "in_progress",
      output: { title: "OpenReviewBot", summary: "Reviewing" }
    });
  });
});
