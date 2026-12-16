import { readFileSync } from "node:fs";
import {
  LogLevelSchema,
  RuntimeContextSchema,
  type RuntimeContext,
  type RuntimeMode
} from "../schemas/runtime.js";

export type Environment = Record<string, string | undefined>;

/** A bad flag or an unsupported value. The CLI reports it without a stack trace. */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export interface RuntimeArgs {
  provider?: string | undefined;
  configPath?: string | undefined;
  reportPath?: string | undefined;
  logLevel?: string | undefined;
  dryRun?: boolean | undefined;
  debug?: boolean | undefined;
}

export interface PullRequestSelection {
  owner: string;
  repo: string;
  number: number;
}

export interface PullRequestArgs {
  pr?: string | undefined;
  repo?: string | undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** GitHub Actions sets both variables. Either one is enough to detect the runner. */
export function detectRuntimeMode(env: Environment): RuntimeMode {
  if (env["GITHUB_ACTIONS"] === "true") {
    return "github_action";
  }
  if (nonEmpty(env["GITHUB_EVENT_PATH"])) {
    return "github_action";
  }
  return "cli";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read the pull request facts from the GitHub Actions event payload.
 * A missing or malformed payload is not fatal. Stage 3 can still work from the
 * CLI flags.
 */
export function readGitHubEvent(env: Environment): {
  repository: string | undefined;
  prNumber: number | undefined;
} {
  let repository = nonEmpty(env["GITHUB_REPOSITORY"]);
  let prNumber: number | undefined;

  const eventPath = nonEmpty(env["GITHUB_EVENT_PATH"]);
  if (eventPath === undefined) {
    return { repository, prNumber };
  }

  try {
    const payload: unknown = JSON.parse(readFileSync(eventPath, "utf-8"));
    if (!isRecord(payload)) {
      return { repository, prNumber };
    }

    const pullRequest = payload["pull_request"];
    if (isRecord(pullRequest) && typeof pullRequest["number"] === "number") {
      const number = pullRequest["number"];
      prNumber = Number.isInteger(number) && number > 0 ? number : undefined;
    }

    const payloadRepo = payload["repository"];
    if (isRecord(payloadRepo) && typeof payloadRepo["full_name"] === "string") {
      repository = nonEmpty(payloadRepo["full_name"]) ?? repository;
    }
  } catch {
    // Unreadable or invalid payload. Fall back to the CLI flags and GITHUB_REPOSITORY.
  }

  return { repository, prNumber };
}

export function buildRuntimeContext(args: RuntimeArgs = {}, env: Environment = process.env): RuntimeContext {
  const provider = nonEmpty(args.provider) ?? "github";
  if (provider !== "github") {
    throw new CliUsageError(`Unsupported provider "${provider}". The MVP supports github only.`);
  }

  const debugFromEnv = (env["OPENREVIEWBOT_DEBUG"] ?? "").toLowerCase() === "true";
  const logLevel =
    args.debug === true
      ? "debug"
      : (nonEmpty(args.logLevel) ??
        nonEmpty(env["OPENREVIEWBOT_LOG_LEVEL"]) ??
        (debugFromEnv ? "debug" : "info"));
  if (!LogLevelSchema.safeParse(logLevel).success) {
    throw new CliUsageError(
      `Invalid log level "${logLevel}". Use debug, info, warn, or error.`
    );
  }

  const parsed = RuntimeContextSchema.safeParse({
    mode: detectRuntimeMode(env),
    dryRun: args.dryRun ?? false,
    configPath: nonEmpty(args.configPath) ?? ".openreviewbot.yml",
    reportPath: nonEmpty(args.reportPath) ?? "openreviewbot-report.json",
    logLevel,
    provider
  });

  if (!parsed.success) {
    const errors = parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ");
    throw new CliUsageError(`Invalid runtime context: ${errors}`);
  }

  return parsed.data;
}

/** Parse "owner/name" into its parts. */
export function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const parts = slug.split("/");
  if (parts.length !== 2) {
    throw new CliUsageError(`Invalid repository "${slug}". Use owner/repo.`);
  }
  const owner = nonEmpty(parts[0]);
  const repo = nonEmpty(parts[1]);
  if (owner === undefined || repo === undefined) {
    throw new CliUsageError(`Invalid repository "${slug}". Use owner/repo.`);
  }
  return { owner, repo };
}

/**
 * Resolve the pull request to review.
 * Flags win over the GitHub Actions event. Returns undefined when the request
 * is incomplete.
 */
export function buildPullRequestSelection(
  args: PullRequestArgs = {},
  env: Environment = process.env
): PullRequestSelection | undefined {
  const event = readGitHubEvent(env);

  const slug = nonEmpty(args.repo) ?? event.repository;
  const numberArg = nonEmpty(args.pr);

  let number: number | undefined;
  if (numberArg !== undefined) {
    if (!/^\d+$/.test(numberArg)) {
      throw new CliUsageError(`Invalid pull request number "${numberArg}". Use a positive integer.`);
    }
    number = Number(numberArg);
    if (number < 1) {
      throw new CliUsageError(`Invalid pull request number "${numberArg}". Use a positive integer.`);
    }
  } else {
    number = event.prNumber;
  }

  if (slug === undefined || number === undefined) {
    return undefined;
  }

  const { owner, repo } = parseRepoSlug(slug);
  return { owner, repo, number };
}
