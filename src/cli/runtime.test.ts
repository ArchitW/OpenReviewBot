import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CliUsageError,
  buildPullRequestSelection,
  buildRuntimeContext,
  detectRuntimeMode,
  parseRepoSlug,
  readGitHubEvent
} from "./runtime.js";

let workDir = "";

function writeEvent(name: string, payload: unknown): string {
  const path = join(workDir, name);
  writeFileSync(path, JSON.stringify(payload), "utf-8");
  return path;
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "openreviewbot-cli-"));
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("detectRuntimeMode", () => {
  it("defaults to cli", () => {
    expect(detectRuntimeMode({})).toBe("cli");
  });

  it("detects GitHub Actions from GITHUB_ACTIONS", () => {
    expect(detectRuntimeMode({ GITHUB_ACTIONS: "true" })).toBe("github_action");
  });

  it("detects GitHub Actions from GITHUB_EVENT_PATH", () => {
    expect(detectRuntimeMode({ GITHUB_EVENT_PATH: "/tmp/event.json" })).toBe("github_action");
  });

  it("ignores an empty GITHUB_EVENT_PATH", () => {
    expect(detectRuntimeMode({ GITHUB_EVENT_PATH: "  " })).toBe("cli");
  });

  it("ignores a non-true GITHUB_ACTIONS value", () => {
    expect(detectRuntimeMode({ GITHUB_ACTIONS: "false" })).toBe("cli");
  });
});

describe("readGitHubEvent", () => {
  it("reads the pull request number and repository", () => {
    const eventPath = writeEvent("event-ok.json", {
      pull_request: { number: 42 },
      repository: { full_name: "acme/api" }
    });

    expect(readGitHubEvent({ GITHUB_EVENT_PATH: eventPath })).toEqual({
      repository: "acme/api",
      prNumber: 42
    });
  });

  it("falls back to GITHUB_REPOSITORY when the payload has no repository", () => {
    const eventPath = writeEvent("event-min.json", { pull_request: { number: 7 } });

    expect(readGitHubEvent({ GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: "acme/web" })).toEqual({
      repository: "acme/web",
      prNumber: 7
    });
  });

  it("survives malformed JSON", () => {
    const path = join(workDir, "event-broken.json");
    writeFileSync(path, "{not json", "utf-8");

    expect(readGitHubEvent({ GITHUB_EVENT_PATH: path, GITHUB_REPOSITORY: "acme/api" })).toEqual({
      repository: "acme/api",
      prNumber: undefined
    });
  });

  it("returns no pull request when the path is absent", () => {
    expect(readGitHubEvent({ GITHUB_REPOSITORY: "acme/api" })).toEqual({
      repository: "acme/api",
      prNumber: undefined
    });
  });

  it("ignores a non-integer pull request number", () => {
    const eventPath = writeEvent("event-bad-pr.json", { pull_request: { number: "42" } });

    expect(readGitHubEvent({ GITHUB_EVENT_PATH: eventPath }).prNumber).toBeUndefined();
  });
});

describe("buildRuntimeContext", () => {
  it("applies defaults", () => {
    expect(buildRuntimeContext({}, {})).toEqual({
      mode: "cli",
      dryRun: false,
      configPath: ".openreviewbot.yml",
      reportPath: "openreviewbot-report.json",
      logLevel: "info",
      provider: "github"
    });
  });

  it("takes the mode, dry run, and paths from args and env", () => {
    const runtime = buildRuntimeContext(
      {
        configPath: "ci/config.yml",
        reportPath: "out/report.json",
        logLevel: "debug",
        dryRun: true
      },
      { GITHUB_ACTIONS: "true" }
    );

    expect(runtime).toEqual({
      mode: "github_action",
      dryRun: true,
      configPath: "ci/config.yml",
      reportPath: "out/report.json",
      logLevel: "debug",
      provider: "github"
    });
  });

  it("rejects a provider outside the MVP", () => {
    expect(() => buildRuntimeContext({ provider: "gitlab" }, {})).toThrow(CliUsageError);
    expect(() => buildRuntimeContext({ provider: "gitlab" }, {})).toThrow(/Unsupported provider/);
  });

  it("rejects an invalid log level", () => {
    expect(() => buildRuntimeContext({ logLevel: "trace" }, {})).toThrow(/Invalid log level/);
  });
});

describe("parseRepoSlug", () => {
  it("splits owner and repo", () => {
    expect(parseRepoSlug("acme/api")).toEqual({ owner: "acme", repo: "api" });
  });

  it("rejects a slug without a slash", () => {
    expect(() => parseRepoSlug("acme")).toThrow(/Use owner\/repo/);
  });

  it("rejects a slug with extra parts", () => {
    expect(() => parseRepoSlug("acme/api/extra")).toThrow(/Use owner\/repo/);
  });

  it("rejects an empty owner", () => {
    expect(() => parseRepoSlug("/api")).toThrow(/Use owner\/repo/);
  });
});

describe("buildPullRequestSelection", () => {
  it("uses the flags first", () => {
    const eventPath = writeEvent("event-sel.json", {
      pull_request: { number: 1 },
      repository: { full_name: "from/event" }
    });

    expect(
      buildPullRequestSelection(
        { pr: "99", repo: "acme/api" },
        { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: "from/env" }
      )
    ).toEqual({ owner: "acme", repo: "api", number: 99 });
  });

  it("falls back to the GitHub Actions event", () => {
    const eventPath = writeEvent("event-sel2.json", {
      pull_request: { number: 12 },
      repository: { full_name: "acme/api" }
    });

    expect(buildPullRequestSelection({}, { GITHUB_EVENT_PATH: eventPath })).toEqual({
      owner: "acme",
      repo: "api",
      number: 12
    });
  });

  it("returns undefined when the request is incomplete", () => {
    expect(buildPullRequestSelection({ pr: "5" }, {})).toBeUndefined();
    expect(buildPullRequestSelection({ repo: "acme/api" }, {})).toBeUndefined();
  });

  it("rejects a non-numeric pull request number", () => {
    expect(() => buildPullRequestSelection({ pr: "abc", repo: "acme/api" }, {})).toThrow(
      /Invalid pull request number/
    );
  });

  it("rejects pull request number zero", () => {
    expect(() => buildPullRequestSelection({ pr: "0", repo: "acme/api" }, {})).toThrow(
      /Invalid pull request number/
    );
  });
});
