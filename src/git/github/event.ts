import { readFileSync } from "node:fs";
import { PullRequestContextSchema, type PullRequestContext } from "../../schemas/git.js";
import { gitProviderError } from "../errors.js";

export type Environment = Record<string, string | undefined>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

function readNumber(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];
  return typeof value === "number" ? value : undefined;
}

function splitSlug(slug: string): { owner: string; repo: string } | undefined {
  const parts = slug.split("/");
  const owner = parts[0];
  const repo = parts[1];
  if (parts.length !== 2 || owner === undefined || repo === undefined) {
    return undefined;
  }
  if (owner.length === 0 || repo.length === 0) {
    return undefined;
  }
  return { owner, repo };
}

/**
 * Read the pull request facts from the GitHub Actions event payload.
 *
 * Returns null when the run is not in a pull request context, so the caller can
 * exit without a failure. A present but unusable payload throws a structured
 * error instead, because that is a configuration fault.
 */
export function detectPullRequestContext(env: Environment = process.env): PullRequestContext | null {
  const eventPath = env["GITHUB_EVENT_PATH"]?.trim();
  if (eventPath === undefined || eventPath.length === 0) {
    return null;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(eventPath, "utf-8"));
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      throw gitProviderError(
        "GITHUB_EVENT_READ_FAILED",
        `Cannot read the GitHub event payload at ${eventPath}`,
        error
      );
    }
    if (error instanceof SyntaxError) {
      throw gitProviderError(
        "GITHUB_EVENT_INVALID",
        `The GitHub event payload at ${eventPath} is not valid JSON`,
        error
      );
    }
    throw gitProviderError(
      "GITHUB_EVENT_READ_FAILED",
      `Cannot read the GitHub event payload at ${eventPath}`,
      error
    );
  }

  if (!isRecord(payload)) {
    throw gitProviderError("GITHUB_EVENT_INVALID", "The GitHub event payload is not an object.");
  }

  // A push, issue, or release event carries no pull_request. Skip without a failure.
  if (payload["pull_request"] === undefined) {
    return null;
  }

  const pullRequest = payload["pull_request"];
  if (!isRecord(pullRequest)) {
    throw gitProviderError("GITHUB_EVENT_INVALID", "The pull_request field is not an object.");
  }

  const repository = payload["repository"];
  const repositorySlug =
    (isRecord(repository) ? readString(repository, "full_name") : undefined) ??
    env["GITHUB_REPOSITORY"]?.trim();
  const target = repositorySlug === undefined ? undefined : splitSlug(repositorySlug);
  if (target === undefined) {
    throw gitProviderError(
      "GITHUB_EVENT_INVALID",
      "Cannot read owner and repo. The event payload has no repository.full_name and GITHUB_REPOSITORY is not set."
    );
  }

  const base = isRecord(pullRequest["base"]) ? pullRequest["base"] : {};
  const head = isRecord(pullRequest["head"]) ? pullRequest["head"] : {};
  const user = isRecord(pullRequest["user"]) ? pullRequest["user"] : {};

  const parsed = PullRequestContextSchema.safeParse({
    provider: "github",
    owner: target.owner,
    repo: target.repo,
    number: readNumber(pullRequest, "number"),
    title: readString(pullRequest, "title"),
    body: readString(pullRequest, "body") ?? "",
    baseSha: readString(base, "sha"),
    headSha: readString(head, "sha"),
    author: readString(user, "login"),
    ...(readString(pullRequest, "html_url") === undefined
      ? {}
      : { url: readString(pullRequest, "html_url") })
  });

  if (!parsed.success) {
    const fields = parsed.error.errors.map((issue) => issue.path.join(".")).join(", ");
    throw gitProviderError(
      "GITHUB_EVENT_INVALID",
      `The pull request event payload is missing or has invalid fields: ${fields}`
    );
  }

  return parsed.data;
}
