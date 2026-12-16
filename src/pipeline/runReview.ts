import { loadConfig } from "../config/loadConfig.js";
import { buildCommentableLines } from "../diff/lineMapper.js";
import { filterFiles } from "../diff/filters.js";
import { buildReviewContext } from "../context/buildContext.js";
import { rankFindings } from "../findings/rankFindings.js";
import { selectFindings } from "../findings/selectFindings.js";
import { validateFindings } from "../findings/validateFindings.js";
import type { GitProvider } from "../git/GitProvider.js";
import { GitHubProvider } from "../git/github/GitHubProvider.js";
import { detectPullRequestContext, type Environment } from "../git/github/event.js";
import { createLLMClient, type LLMClient } from "../llm/index.js";
import {
  publishInlineComments,
  upsertSummaryComment,
  type InlineCommentFailure
} from "../publisher/publishReview.js";
import { buildReport, writeReport as writeReportFile } from "../report/writeReport.js";
import type { PublishedComment } from "../schemas/comments.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import type { LogLevel, RuntimeContext } from "../schemas/runtime.js";
import type { ReviewReport, ReviewStats, ReviewSummary } from "../schemas/reports.js";
import { runCombinedReviewSkill } from "../skills/combinedReviewSkill.js";
import { PROMPT_VERSION } from "../skills/prompts/index.js";
import {
  errorsFromSkillMessages,
  failedReviewSummary,
  formatError,
  hasLlmFailure,
  recordError,
  recordInlineFailures
} from "./errorHandling.js";
import { determineExitCode } from "./jobStatus.js";

export interface PipelineLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface PipelineSelection {
  owner: string;
  repo: string;
  number: number;
}

export interface PipelineDependencies {
  /** Injected git provider for tests or custom hosts. */
  git?: GitProvider;
  /** Injected LLM client for tests. */
  llm?: LLMClient;
  /** Environment for event detection, tokens, and LLM settings. */
  env?: Environment;
  /** Pull request selection from CLI flags. */
  selection?: PipelineSelection;
  /** Logger override for tests. */
  logger?: PipelineLogger;
  /** Report writer override for tests. */
  writeReport?: (path: string, report: ReviewReport) => Promise<void>;
  /** Config overrides from action inputs or CLI flags. */
  configOverrides?: Record<string, unknown>;
}

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3
};

function defaultLogger(level: LogLevel): PipelineLogger {
  const threshold = LOG_LEVEL_WEIGHT[level];
  const write = (message: string): void => {
    process.stdout.write(`${message}\n`);
  };
  return {
    debug: (message) => {
      if (threshold <= LOG_LEVEL_WEIGHT.debug) {
        write(message);
      }
    },
    info: (message) => {
      if (threshold <= LOG_LEVEL_WEIGHT.info) {
        write(message);
      }
    },
    warn: (message) => {
      if (threshold <= LOG_LEVEL_WEIGHT.warn) {
        console.warn(message);
      }
    },
    error: (message) => {
      if (threshold <= LOG_LEVEL_WEIGHT.error) {
        console.error(message);
      }
    }
  };
}

function selectDefaultProvider(
  deps: PipelineDependencies,
  env: Environment
): GitProvider | undefined {
  let target = deps.selection;
  if (target === undefined) {
    const fromEvent = detectPullRequestContext(env);
    if (fromEvent === null) {
      return undefined;
    }
    target = { owner: fromEvent.owner, repo: fromEvent.repo, number: fromEvent.number };
  }

  const token = env["GITHUB_TOKEN"];
  if (token === undefined || token.length === 0) {
    throw new Error("GITHUB_TOKEN is required to read and publish GitHub pull request data.");
  }

  return new GitHubProvider({
    token,
    owner: target.owner,
    repo: target.repo,
    prNumber: target.number,
    env
  });
}

/**
 * Run the complete review pipeline.
 *
 * Returns the process exit code (0 success, 1 error, 2 blocking findings).
 * Configuration errors throw so the caller can fail fast.
 */
export async function runOpenReviewBot(
  runtime: RuntimeContext,
  deps: PipelineDependencies = {}
): Promise<number> {
  const env = deps.env ?? process.env;
  const logger = deps.logger ?? defaultLogger(runtime.logLevel);
  const writeReport = deps.writeReport ?? writeReportFile;

  logger.debug(`OpenReviewBot pipeline start (mode=${runtime.mode}, provider=${runtime.provider}).`);

  // Stage 2: load and validate config. Invalid config fails fast.
  const config = loadConfig(runtime.configPath, deps.configOverrides ?? {}, env);

  if (!config.enabled) {
    logger.info("OpenReviewBot is disabled (enabled: false). No review runs.");
    return 0;
  }

  // Stage 1 and 3: initialize the git provider and detect the pull request.
  const git = deps.git ?? selectDefaultProvider(deps, env);
  if (git === undefined) {
    logger.info("No pull request context found. Nothing to review.");
    return 0;
  }

  const pr = await git.getPullRequestContext();
  logger.info(`Reviewing ${pr.owner}/${pr.repo}#${pr.number}: ${pr.title}`);

  // Stage 4: fetch changed files and diffs.
  const changedFiles = await git.getChangedFiles(pr.number);

  // Stage 5: filter files by path rules, generated/binary checks, and patches.
  const candidateFiles = filterFiles(changedFiles, config.paths);
  const reviewableFiles = candidateFiles.filter((file) => file.reviewable);
  const skippedFiles = candidateFiles
    .filter((file) => !file.reviewable)
    .map((file) => ({
      path: file.path,
      reason: file.skipReason ?? "File is not reviewable."
    }));

  // Stage 6: parse diff and collect commentable lines.
  const commentableLines = buildCommentableLines(reviewableFiles);

  // Stage 7 and 8: apply secret redaction and build review context.
  const reviewContext = buildReviewContext({
    pr,
    reviewableFiles,
    commentableLines,
    config
  });

  const errors: string[] = [];
  let summary: ReviewSummary;
  let selectedFindings: ValidatedFinding[];
  let findingsTotal = 0;
  let findingsValid = 0;
  let hasLlmError = false;

  if (reviewableFiles.length === 0) {
    summary = failedReviewSummary("No reviewable files were found in this pull request.");
    selectedFindings = [];
  } else {
    // Stage 9: run review skills against the redacted context.
    const llm = deps.llm ?? createLLMClient(config.llm, { env });
    if (config.privacy.log_prompt_metadata) {
      logger.debug(
        `LLM prompt metadata: skill=combined_review model=${config.llm.model} prompt_version=${PROMPT_VERSION} files=${reviewableFiles.length} chunks=${reviewContext.chunks.length} chunked=${String(reviewContext.chunked)} diff_chars=${reviewContext.diffText.length}`
      );
    }
    const skillResult = await runCombinedReviewSkill(
      {
        pr,
        files: reviewableFiles,
        commentableLines: reviewContext.commentableLines,
        config,
        diffText: reviewContext.diffText
      },
      llm
    );
    if (config.privacy.log_prompt_metadata) {
      logger.debug(
        `LLM response metadata: skill=combined_review model=${skillResult.rawResponse?.model ?? config.llm.model} findings=${skillResult.findings.length} errors=${skillResult.errors.length}`
      );
    }

    const skillErrors = errorsFromSkillMessages(skillResult.errors);
    for (const structured of skillErrors) {
      errors.push(formatError(structured));
      logger.error(formatError(structured));
    }
    hasLlmError = hasLlmFailure(skillErrors);

    summary = skillResult.summary ?? failedReviewSummary("The review produced no summary.");

    // Stage 10: validate findings against changed files, lines, and confidence.
    const validatedFindings = validateFindings(skillResult.findings, {
      changedFiles: reviewableFiles,
      commentableLines: reviewContext.commentableLines,
      minConfidence: config.review.min_confidence
    });

    findingsTotal = validatedFindings.length;
    findingsValid = validatedFindings.filter((finding) => finding.valid).length;

    // Stage 11: rank and select findings.
    const rankedFindings = rankFindings(validatedFindings);
    selectedFindings = selectFindings(rankedFindings, config.review.max_comments);
  }

  // Stage 13 and 14: publish comments unless this is a dry run.
  const publishedComments: PublishedComment[] = [];
  let failedFindings: ValidatedFinding[] = [];

  if (!runtime.dryRun) {
    if (config.comments.inline && !hasLlmError && selectedFindings.length > 0) {
      const inlineResult = await publishInlineComments(pr, selectedFindings, config, git);
      publishedComments.push(...inlineResult.published);

      if (inlineResult.failed.length > 0) {
        const inlineErrors = recordInlineFailures(errors, inlineResult.failed);
        for (const structured of inlineErrors) {
          logger.warn(formatError(structured));
        }
      }

      const failedIds = new Set(
        inlineResult.failed.map((failure: InlineCommentFailure) => failure.finding.id)
      );
      const failed = selectedFindings.filter((finding) => failedIds.has(finding.id));
      failedFindings = failed;
      selectedFindings = selectedFindings.filter((finding) => !failedIds.has(finding.id));
    } else {
      failedFindings = [];
    }

    if (config.comments.summary) {
      try {
        const summaryComment = await upsertSummaryComment(
          pr,
          {
            summary,
            model: config.llm.model,
            filesReviewed: reviewableFiles.length,
            findings: selectedFindings,
            skippedFiles,
            ...(failedFindings.length === 0 ? {} : { failedFindings })
          },
          config,
          git
        );
        publishedComments.push(summaryComment);
      } catch (error) {
        const structured = recordError(errors, error, {
          stage: "publishing",
          code: "GITHUB_SUMMARY_POST_FAILED",
          recoverable: true
        });
        logger.warn(`Could not publish the summary comment: ${formatError(structured)}`);
      }
    }
  }

  // Stage 12: build and write the report artifact.
  const stats: ReviewStats = {
    files_changed: changedFiles.length,
    files_reviewed: reviewableFiles.length,
    files_skipped: skippedFiles.length,
    diff_chars: reviewContext.diffText.length,
    findings_total: findingsTotal,
    findings_valid: findingsValid,
    findings_published: publishedComments.filter((comment) => comment.type === "inline").length
  };

  const report = buildReport({
    pr,
    model: config.llm.model,
    summary,
    stats,
    skippedFiles,
    findings: [...selectedFindings, ...failedFindings],
    publishedComments,
    errors
  });

  await writeReport(runtime.reportPath, report);
  logger.info(`Report written to ${runtime.reportPath}.`);

  // Stage 15: determine job status.
  const exitCode = determineExitCode(report, config.review.fail_on, {
    dryRun: runtime.dryRun,
    hasLlmError,
    strict: config.strict,
    log: (message) => {
      logger.info(message);
    }
  });

  if (runtime.dryRun) {
    logger.info(`Dry run summary (${summary.risk_level}): ${summary.text}`);
    for (const finding of [...selectedFindings, ...failedFindings]) {
      logger.info(
        `Dry run finding ${finding.id}: ${finding.severity}/${finding.category} ${finding.file}:${finding.line} ${finding.title}`
      );
    }
  }

  return exitCode;
}
