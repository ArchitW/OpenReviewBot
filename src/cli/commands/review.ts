import { discoverConfigPath } from "../../config/discoverConfig.js";
import { loadConfig } from "../../config/loadConfig.js";
import {
  runOpenReviewBot,
  type PipelineDependencies
} from "../../pipeline/runReview.js";
import type { OpenReviewBotConfig } from "../../schemas/config.js";
import type { RuntimeContext } from "../../schemas/runtime.js";
import {
  CliUsageError,
  buildPullRequestSelection,
  buildRuntimeContext,
  type Environment,
  type PullRequestArgs,
  type PullRequestSelection,
  type RuntimeArgs
} from "../runtime.js";

export const EXIT_SUCCESS = 0;
export const EXIT_ERROR = 1;
/** Reserved for a completed review that reports a finding listed in review.fail_on. */
export const EXIT_BLOCKING_FINDINGS = 2;

export interface ReviewCommandOptions extends RuntimeArgs, PullRequestArgs {
  provider?: string | undefined;
  config?: string | undefined;
  debug?: boolean | undefined;
}

export type ReviewDependencies = Omit<PipelineDependencies, "env" | "selection">;

function printError(error: unknown): number {
  if (error instanceof CliUsageError) {
    console.error(`error: ${error.message}`);
  } else if (error instanceof Error) {
    console.error(`error: ${error.message}`);
  } else {
    console.error(`error: ${String(error)}`);
  }
  return EXIT_ERROR;
}

function printRuntimeSummary(
  runtime: RuntimeContext,
  selection: PullRequestSelection,
  config: OpenReviewBotConfig
): void {
  console.warn(`Mode: ${runtime.mode}`);
  console.warn(`Model: ${config.llm.model}`);
  console.warn(`Config: ${runtime.configPath}`);
  console.warn(`Report: ${runtime.reportPath}`);
  console.warn(`Log level: ${runtime.logLevel}`);
  console.warn(`Pull request: ${selection.owner}/${selection.repo}#${selection.number}`);
  if (runtime.dryRun) {
    console.warn("Dry run: comments will not be published.");
  }
}

function validateRequiredEnvironment(config: OpenReviewBotConfig, env: Environment): void {
  const apiKeyEnv = config.llm.api_key_env;
  const apiKey = env[apiKeyEnv];
  if (apiKey === undefined || apiKey.trim().length === 0) {
    throw new CliUsageError(
      `LLM configuration is incomplete. Missing environment variable: ${apiKeyEnv}. Set ${apiKeyEnv} to your LLM API key (use "dummy" if the endpoint does not require auth).`
    );
  }
}

/**
 * Run the review command.
 * Returns the process exit code: 0 success, 1 error, 2 blocking findings.
 */
export async function runReview(
  options: ReviewCommandOptions = {},
  env: Environment = process.env,
  deps: ReviewDependencies = {}
): Promise<number> {
  let runtime: RuntimeContext;
  let selection: PullRequestSelection | undefined;
  let config: OpenReviewBotConfig;

  try {
    const explicitConfig = options.config?.trim();
    const configPath =
      explicitConfig !== undefined && explicitConfig.length > 0
        ? explicitConfig
        : discoverConfigPath();
    runtime = buildRuntimeContext(
      {
        provider: options.provider,
        configPath,
        reportPath: options.reportPath,
        logLevel: options.logLevel,
        dryRun: options.dryRun,
        debug: options.debug
      },
      env
    );
    config = loadConfig(runtime.configPath, {}, env);
    selection = buildPullRequestSelection({ pr: options.pr, repo: options.repo }, env);
  } catch (error) {
    return printError(error);
  }

  if (!config.enabled) {
    console.warn("OpenReviewBot is disabled (enabled: false). No review runs.");
    return EXIT_SUCCESS;
  }

  // SRS stage 3: outside a pull request context, exit without a failure.
  if (selection === undefined) {
    console.warn("Not in a pull request context. Nothing to review.");
    return EXIT_SUCCESS;
  }

  try {
    validateRequiredEnvironment(config, env);
  } catch (error) {
    return printError(error);
  }

  printRuntimeSummary(runtime, selection, config);

  try {
    return await runOpenReviewBot(runtime, {
      ...deps,
      env,
      selection
    });
  } catch (error) {
    return printError(error);
  }
}
