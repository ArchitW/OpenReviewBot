import { buildRuntimeContext, type Environment } from "../cli/runtime.js";
import { SeveritySchema, type Severity } from "../schemas/config.js";
import type { RuntimeContext } from "../schemas/runtime.js";

export interface ActionRawInputs {
  config?: string;
  dryRun?: string;
  failOn?: string;
  maxComments?: string;
  reportPath?: string;
  env: Environment;
}

export interface ActionSetup {
  runtime: RuntimeContext;
  overrides: Record<string, unknown>;
}

function clean(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseBoolean(value: string | undefined): boolean {
  return clean(value)?.toLowerCase() === "true";
}

function parseFailOn(value: string): Severity[] {
  const parts = value
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    throw new Error('Invalid fail-on input. Use comma-separated severities such as "critical,high".');
  }

  const severities: Severity[] = [];
  for (const part of parts) {
    const parsed = SeveritySchema.safeParse(part);
    if (!parsed.success) {
      throw new Error(
        `Invalid fail-on severity "${part}". Use low, medium, high, or critical.`
      );
    }
    severities.push(parsed.data);
  }
  return severities;
}

function parseMaxComments(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid max-comments input "${value}". Use an integer from 0 to 100.`);
  }
  const parsed = Number(value);
  if (parsed < 0 || parsed > 100) {
    throw new Error(`Invalid max-comments input "${value}". Use an integer from 0 to 100.`);
  }
  return parsed;
}

function parseTimeoutSeconds(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(
      `Invalid OPENREVIEWBOT_TIMEOUT_SECONDS value "${value}". Use a positive integer.`
    );
  }
  return Number(value);
}

/**
 * Build the runtime context and config overrides from GitHub Action inputs and
 * environment variables.
 */
export function buildActionSetup(raw: ActionRawInputs): ActionSetup {
  const env = raw.env;
  const debugFromEnv = parseBoolean(env["OPENREVIEWBOT_DEBUG"]);
  const logLevel =
    clean(env["OPENREVIEWBOT_LOG_LEVEL"]) ?? (debugFromEnv ? "debug" : undefined);

  const dryRunInput = clean(raw.dryRun);
  const dryRun =
    dryRunInput !== undefined
      ? parseBoolean(dryRunInput)
      : parseBoolean(env["OPENREVIEWBOT_DRY_RUN"]);
  const configPath = clean(raw.config) ?? clean(env["OPENREVIEWBOT_CONFIG"]);
  const reportPath =
    clean(raw.reportPath) ?? clean(env["OPENREVIEWBOT_REPORT_PATH"]);

  const runtime = buildRuntimeContext(
    {
      provider: "github",
      dryRun,
      logLevel,
      ...(configPath === undefined ? {} : { configPath }),
      ...(reportPath === undefined ? {} : { reportPath })
    },
    env
  );

  const overrides: Record<string, unknown> = {};
  const reviewOverrides: Record<string, unknown> = {};
  const llmOverrides: Record<string, unknown> = {};

  const failOnInput = clean(raw.failOn);
  if (failOnInput !== undefined) {
    reviewOverrides["fail_on"] = parseFailOn(failOnInput);
  }

  const maxCommentsInput = clean(raw.maxComments);
  if (maxCommentsInput !== undefined) {
    reviewOverrides["max_comments"] = parseMaxComments(maxCommentsInput);
  }

  const timeoutInput = clean(env["OPENREVIEWBOT_TIMEOUT_SECONDS"]);
  if (timeoutInput !== undefined) {
    llmOverrides["timeout_seconds"] = parseTimeoutSeconds(timeoutInput);
  }

  if (Object.keys(reviewOverrides).length > 0) {
    overrides["review"] = reviewOverrides;
  }
  if (Object.keys(llmOverrides).length > 0) {
    overrides["llm"] = llmOverrides;
  }

  return { runtime, overrides };
}
