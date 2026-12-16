#!/usr/bin/env node
import { Command } from "commander";
import { readPackageVersion } from "../version.js";
import { runReview, type ReviewCommandOptions } from "./commands/review.js";
import { EXIT_ERROR } from "./commands/review.js";

const VERSION = readPackageVersion();

const EXAMPLES = `
Examples:
  $ openreviewbot review
  $ openreviewbot review --pr 123 --repo owner/repo
  $ openreviewbot review --dry-run
  $ openreviewbot review --debug
  $ openreviewbot review --config ./ci/.openreviewbot.yml --log-level debug
  $ openreviewbot review --version

Config discovery:
  When --config is omitted, OpenReviewBot looks for .openreviewbot.yml in the
  current directory and each parent directory up to the git root.

In GitHub Actions, the pull request is read from GITHUB_EVENT_PATH and
GITHUB_REPOSITORY. Pass --pr and --repo to override them.
`;

const program = new Command();

program
  .name("openreviewbot")
  .description("Self-hostable AI pull request review bot using local or OpenAI-compatible LLMs")
  .version(VERSION);

program
  .command("review")
  .description("Review a pull request and publish findings")
  .option("-p, --provider <provider>", "Git provider (github)", "github")
  .option("-c, --config <path>", "Config file path (default: discover .openreviewbot.yml)")
  .option("--pr <number>", "Pull request number")
  .option("--repo <owner/repo>", "Repository in owner/repo format")
  .option("--dry-run", "Run the review without posting comments and print findings to stdout", false)
  .option("--debug", "Enable debug logging, including prompt and response metadata", false)
  .option("--report-path <path>", "Path for the JSON report", "openreviewbot-report.json")
  .option("--log-level <level>", "Log level: debug, info, warn, error", "info")
  .addHelpText("after", EXAMPLES)
  .action(async (options: ReviewCommandOptions) => {
    process.exitCode = await runReview(options);
  });

program.addHelpText("after", EXAMPLES);

program.parseAsync(process.argv).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`error: ${message}`);
  process.exitCode = EXIT_ERROR;
});
