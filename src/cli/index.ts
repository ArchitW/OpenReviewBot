#!/usr/bin/env node
import { Command } from "commander";
import { loadConfig } from "../config/loadConfig.js";

interface ReviewOptions {
  provider: string;
  config: string;
  pr?: string;
  repo?: string;
  dryRun: boolean;
  reportPath: string;
  logLevel: string;
}

const program = new Command();

program
  .name("openreviewbot")
  .description("Self-hostable AI PR review bot using local or OpenAI-compatible LLMs")
  .version("0.1.0");

program
  .command("review")
  .description("Review a pull request")
  .option("-p, --provider <provider>", "Git provider (github)", "github")
  .option("-c, --config <path>", "Config file path", ".openreviewbot.yml")
  .option("--pr <number>", "Pull request number")
  .option("--repo <owner/repo>", "Repository in owner/repo format")
  .option("--dry-run", "Run without posting comments", false)
  .option("--report-path <path>", "Path to write JSON report", "openreviewbot-report.json")
  .option("--log-level <level>", "Log level (debug|info|warn|error)", "info")
  .action((options: ReviewOptions) => {
    console.warn("OpenReviewBot review command");
    console.warn("Options:", options);
    console.warn("Config file:", options.config);
    
    try {
      const config = loadConfig(options.config);
      console.warn("Config loaded:", JSON.stringify(config, null, 2));
    } catch (error) {
      console.error("Config load failed:", error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  });

program.parse();