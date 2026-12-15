import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitProviderError } from "../errors.js";
import { detectPullRequestContext } from "./event.js";

let workDir = "";

function writeEvent(name: string, payload: unknown): string {
  const path = join(workDir, name);
  writeFileSync(path, JSON.stringify(payload), "utf-8");
  return path;
}

function pullRequestEvent(): Record<string, unknown> {
  return {
    action: "opened",
    number: 42,
    pull_request: {
      number: 42,
      title: "Add password reset flow",
      body: "Adds the endpoint.",
      base: { sha: "base123" },
      head: { sha: "head456" },
      user: { login: "dev-user" },
      html_url: "https://github.com/acme/api/pull/42"
    },
    repository: { full_name: "acme/api" }
  };
}

function catchError(fn: () => unknown): GitProviderError {
  try {
    fn();
  } catch (error) {
    return error as GitProviderError;
  }
  throw new Error("Expected the call to throw.");
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "openreviewbot-event-"));
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("detectPullRequestContext", () => {
  it("builds the context from the event payload", () => {
    const eventPath = writeEvent("pr.json", pullRequestEvent());

    expect(detectPullRequestContext({ GITHUB_EVENT_PATH: eventPath })).toEqual({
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
  });

  it("uses GITHUB_REPOSITORY when the payload has no repository", () => {
    const payload = pullRequestEvent();
    delete payload["repository"];
    const eventPath = writeEvent("pr-no-repo.json", payload);

    const context = detectPullRequestContext({
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: "acme/web"
    });

    expect(context?.owner).toBe("acme");
    expect(context?.repo).toBe("web");
  });

  it("turns a null body into an empty string", () => {
    const payload = pullRequestEvent();
    const pullRequest = payload["pull_request"] as Record<string, unknown>;
    pullRequest["body"] = null;
    const eventPath = writeEvent("pr-null-body.json", payload);

    expect(detectPullRequestContext({ GITHUB_EVENT_PATH: eventPath })?.body).toBe("");
  });

  it("returns null when GITHUB_EVENT_PATH is absent", () => {
    expect(detectPullRequestContext({})).toBeNull();
    expect(detectPullRequestContext({ GITHUB_EVENT_PATH: "   " })).toBeNull();
  });

  it("returns null for an event without a pull request", () => {
    const eventPath = writeEvent("push.json", { ref: "refs/heads/main", repository: { full_name: "acme/api" } });

    expect(detectPullRequestContext({ GITHUB_EVENT_PATH: eventPath })).toBeNull();
  });

  it("throws a descriptive error for invalid JSON", () => {
    const path = join(workDir, "broken.json");
    writeFileSync(path, "{not json", "utf-8");

    const error = catchError(() => detectPullRequestContext({ GITHUB_EVENT_PATH: path }));

    expect(error).toBeInstanceOf(GitProviderError);
    expect(error.detail.code).toBe("GITHUB_EVENT_INVALID");
    expect(error.detail.message).toContain("not valid JSON");
    expect(error.detail.recoverable).toBe(true);
  });

  it("throws when the payload file is missing", () => {
    const error = catchError(() =>
      detectPullRequestContext({ GITHUB_EVENT_PATH: join(workDir, "absent.json") })
    );

    expect(error.detail.code).toBe("GITHUB_EVENT_READ_FAILED");
  });

  it("names the invalid fields", () => {
    const payload = pullRequestEvent();
    const pullRequest = payload["pull_request"] as Record<string, unknown>;
    pullRequest["number"] = "42";
    pullRequest["base"] = {};
    const eventPath = writeEvent("pr-bad.json", payload);

    const error = catchError(() => detectPullRequestContext({ GITHUB_EVENT_PATH: eventPath }));

    expect(error.detail.code).toBe("GITHUB_EVENT_INVALID");
    expect(error.detail.message).toContain("number");
    expect(error.detail.message).toContain("baseSha");
  });

  it("throws when owner and repo cannot be read", () => {
    const payload = pullRequestEvent();
    delete payload["repository"];
    const eventPath = writeEvent("pr-no-target.json", payload);

    const error = catchError(() => detectPullRequestContext({ GITHUB_EVENT_PATH: eventPath }));

    expect(error.detail.code).toBe("GITHUB_EVENT_INVALID");
    expect(error.detail.message).toContain("GITHUB_REPOSITORY");
  });

  it("rejects a payload that is not an object", () => {
    const eventPath = writeEvent("array.json", [1, 2, 3]);

    const error = catchError(() => detectPullRequestContext({ GITHUB_EVENT_PATH: eventPath }));

    expect(error.detail.code).toBe("GITHUB_EVENT_INVALID");
  });
});
