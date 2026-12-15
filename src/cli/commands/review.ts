import { loadConfig } from "../../config/loadConfig.js";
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
}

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

/**
 * Run the review command.
 * Returns the process exit code: 0 success, 1 error, 2 blocking findings.
 */
export function runReview(
  options: ReviewCommandOptions = {},
  env: Environment = process.env
): number {
  let runtime: RuntimeContext;
  let selection: PullRequestSelection | undefined;
  let config: OpenReviewBotConfig;

  try {
    runtime = buildRuntimeContext(
      {
        provider: options.provider,
        configPath: options.config,
        reportPath: options.reportPath,
        logLevel: options.logLevel,
        dryRun: options.dryRun
      },
      env
    );
    config = loadConfig(runtime.configPath);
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

  printRuntimeSummary(runtime, selection, config);

  console.error("error: the review pipeline is not implemented yet (ticket T-024). No comments were posted.");
  return EXIT_ERROR;
}
