import { Octokit } from "@octokit/rest";
import {
  PublishedCommentSchema,
  type InlineComment,
  type PublishedComment,
  type SummaryComment
} from "../../schemas/comments.js";
import {
  ChangedFileSchema,
  PullRequestContextSchema,
  type ChangedFile,
  type PullRequestContext
} from "../../schemas/git.js";
import type { GitProvider } from "../GitProvider.js";
import { gitProviderError } from "../errors.js";
import { detectPullRequestContext, type Environment } from "./event.js";
import type { CheckStatusUpdate } from "../types.js";

const PER_PAGE = 100;
const MAX_PAGES = 50;
const CHECK_NAME = "OpenReviewBot";

/** The GitHub REST calls that this provider uses. Narrow on purpose, so tests can inject a fake. */
export interface GitHubRestClient {
  pulls: {
    get(params: {
      owner: string;
      repo: string;
      pull_number: number;
    }): Promise<{ data: unknown }>;
    listFiles(params: {
      owner: string;
      repo: string;
      pull_number: number;
      per_page: number;
      page: number;
    }): Promise<{ data: unknown }>;
    createReviewComment(params: {
      owner: string;
      repo: string;
      pull_number: number;
      body: string;
      commit_id: string;
      path: string;
      line: number;
      side: "RIGHT" | "LEFT";
    }): Promise<{ data: unknown }>;
  };
  issues: {
    listComments(params: {
      owner: string;
      repo: string;
      issue_number: number;
      per_page: number;
      page: number;
    }): Promise<{ data: unknown }>;
    createComment(params: {
      owner: string;
      repo: string;
      issue_number: number;
      body: string;
    }): Promise<{ data: unknown }>;
    updateComment(params: {
      owner: string;
      repo: string;
      comment_id: number;
      body: string;
    }): Promise<{ data: unknown }>;
  };
  checks: {
    create(params: {
      owner: string;
      repo: string;
      name: string;
      head_sha: string;
      status: CheckStatusUpdate["status"];
      conclusion?: CheckStatusUpdate["conclusion"];
      output: { title: string; summary: string };
    }): Promise<{ data: unknown }>;
  };
}

export interface GitHubProviderOptions {
  token: string;
  owner: string;
  repo: string;
  prNumber: number;
  /** Injected REST client for tests. Defaults to Octokit with the token. */
  client?: GitHubRestClient;
  /** Environment for event payload detection. Defaults to process.env. */
  env?: Environment;
}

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

export class GitHubProvider implements GitProvider {
  private readonly client: GitHubRestClient;
  private readonly owner: string;
  private readonly repo: string;
  private readonly prNumber: number;
  private readonly env: Environment;
  private context: PullRequestContext | undefined;

  constructor(options: GitHubProviderOptions) {
    this.owner = options.owner;
    this.repo = options.repo;
    this.prNumber = options.prNumber;
    this.env = options.env ?? process.env;
    this.client =
      options.client ?? (new Octokit({ auth: options.token }).rest as unknown as GitHubRestClient);
  }

  private async send(
    code: string,
    message: string,
    action: () => Promise<{ data: unknown }>
  ): Promise<unknown> {
    try {
      const response = await action();
      return response.data;
    } catch (error) {
      throw gitProviderError(code, message, error);
    }
  }

  private parsePullRequest(payload: unknown): PullRequestContext {
    if (!isRecord(payload)) {
      throw gitProviderError("GITHUB_INVALID_RESPONSE", "The pull request response is not an object.");
    }

    const base = isRecord(payload["base"]) ? payload["base"] : {};
    const head = isRecord(payload["head"]) ? payload["head"] : {};
    const user = isRecord(payload["user"]) ? payload["user"] : {};

    const parsed = PullRequestContextSchema.safeParse({
      provider: "github",
      owner: this.owner,
      repo: this.repo,
      number: readNumber(payload, "number") ?? this.prNumber,
      title: readString(payload, "title"),
      body: readString(payload, "body") ?? "",
      baseSha: readString(base, "sha"),
      headSha: readString(head, "sha"),
      author: readString(user, "login"),
      ...(readString(payload, "html_url") === undefined
        ? {}
        : { url: readString(payload, "html_url") })
    });

    if (!parsed.success) {
      throw gitProviderError(
        "GITHUB_INVALID_RESPONSE",
        "The pull request response does not match the contract."
      );
    }

    return parsed.data;
  }

  private parseChangedFile(payload: unknown): ChangedFile {
    if (!isRecord(payload)) {
      throw gitProviderError("GITHUB_INVALID_RESPONSE", "A changed file entry is not an object.");
    }

    const parsed = ChangedFileSchema.safeParse({
      path: readString(payload, "filename") ?? "",
      status: readString(payload, "status") ?? "",
      additions: readNumber(payload, "additions") ?? 0,
      deletions: readNumber(payload, "deletions") ?? 0,
      changes: readNumber(payload, "changes") ?? 0,
      ...(readString(payload, "previous_filename") === undefined
        ? {}
        : { previousPath: readString(payload, "previous_filename") }),
      ...(readString(payload, "patch") === undefined ? {} : { patch: readString(payload, "patch") }),
      ...(readString(payload, "raw_url") === undefined ? {} : { rawUrl: readString(payload, "raw_url") }),
      ...(readString(payload, "blob_url") === undefined
        ? {}
        : { blobUrl: readString(payload, "blob_url") })
    });

    if (!parsed.success) {
      const errors = parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ");
      throw gitProviderError("GITHUB_INVALID_RESPONSE", `A changed file entry is invalid (${errors}).`);
    }

    return parsed.data;
  }

  private parseComment(payload: unknown, type: "summary" | "inline", comment?: InlineComment): PublishedComment {
    if (!isRecord(payload)) {
      throw gitProviderError("GITHUB_INVALID_RESPONSE", "The comment response is not an object.");
    }

    const id = payload["id"];
    const url = readString(payload, "html_url");

    const parsed = PublishedCommentSchema.safeParse({
      id: typeof id === "number" || typeof id === "string" ? id : 0,
      type,
      ...(comment === undefined ? {} : { file: comment.file, line: comment.line }),
      ...(comment?.findingId === undefined ? {} : { findingId: comment.findingId }),
      ...(url === undefined ? {} : { url })
    });

    if (!parsed.success) {
      throw gitProviderError("GITHUB_INVALID_RESPONSE", "The comment response does not match the contract.");
    }

    return parsed.data;
  }

  async getPullRequestContext(): Promise<PullRequestContext> {
    // In GitHub Actions the event payload already holds the pull request facts.
    const fromEvent = detectPullRequestContext(this.env);
    if (
      fromEvent !== null &&
      fromEvent.owner === this.owner &&
      fromEvent.repo === this.repo &&
      fromEvent.number === this.prNumber
    ) {
      this.context = fromEvent;
      return fromEvent;
    }

    const { owner, repo, prNumber } = this;
    const data = await this.send(
      "GITHUB_PR_CONTEXT_FAILED",
      `Cannot read pull request #${prNumber} in ${owner}/${repo}`,
      () => this.client.pulls.get({ owner, repo, pull_number: prNumber })
    );

    const context = this.parsePullRequest(data);
    this.context = context;
    return context;
  }

  private async ensureContext(): Promise<PullRequestContext> {
    return this.context ?? (await this.getPullRequestContext());
  }

  async getChangedFiles(prNumber: number = this.prNumber): Promise<ChangedFile[]> {
    const { owner, repo } = this;
    const files: ChangedFile[] = [];

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const data = await this.send(
        "GITHUB_FILES_FETCH_FAILED",
        `Cannot read the changed files of pull request #${prNumber} in ${owner}/${repo}`,
        () => this.client.pulls.listFiles({ owner, repo, pull_number: prNumber, per_page: PER_PAGE, page })
      );

      if (!Array.isArray(data)) {
        throw gitProviderError("GITHUB_INVALID_RESPONSE", "The changed file list is not an array.");
      }

      for (const entry of data) {
        files.push(this.parseChangedFile(entry));
      }

      if (data.length < PER_PAGE) {
        break;
      }
    }

    return files;
  }

  async postSummaryComment(
    comment: SummaryComment,
    options?: { updateExisting?: boolean }
  ): Promise<PublishedComment> {
    const { owner, repo, prNumber } = this;
    const existingId =
      options?.updateExisting === false
        ? undefined
        : await this.findSummaryCommentId(comment.marker);

    if (existingId !== undefined) {
      const data = await this.send(
        "GITHUB_SUMMARY_UPDATE_FAILED",
        `Cannot update the summary comment on ${owner}/${repo}#${prNumber}`,
        () =>
          this.client.issues.updateComment({
            owner,
            repo,
            comment_id: existingId,
            body: comment.body
          })
      );
      return this.parseComment(data, "summary");
    }

    const data = await this.send(
      "GITHUB_SUMMARY_POST_FAILED",
      `Cannot post the summary comment on ${owner}/${repo}#${prNumber}`,
      () =>
        this.client.issues.createComment({
          owner,
          repo,
          issue_number: prNumber,
          body: comment.body
        })
    );

    return this.parseComment(data, "summary");
  }

  private async findSummaryCommentId(marker: string): Promise<number | undefined> {
    const { owner, repo, prNumber } = this;

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const data = await this.send(
        "GITHUB_SUMMARY_LIST_FAILED",
        `Cannot list the comments of ${owner}/${repo}#${prNumber}`,
        () =>
          this.client.issues.listComments({
            owner,
            repo,
            issue_number: prNumber,
            per_page: PER_PAGE,
            page
          })
      );

      if (!Array.isArray(data)) {
        throw gitProviderError("GITHUB_INVALID_RESPONSE", "The comment list is not an array.");
      }

      for (const entry of data) {
        if (isRecord(entry) && typeof entry["body"] === "string" && entry["body"].includes(marker)) {
          const id = entry["id"];
          if (typeof id === "number") {
            return id;
          }
        }
      }

      if (data.length < PER_PAGE) {
        break;
      }
    }

    return undefined;
  }

  async postInlineComments(comments: InlineComment[]): Promise<PublishedComment[]> {
    if (comments.length === 0) {
      return [];
    }

    const { owner, repo, prNumber } = this;
    const context = await this.ensureContext();
    const published: PublishedComment[] = [];

    for (const comment of comments) {
      const data = await this.send(
        "GITHUB_INLINE_POST_FAILED",
        `Cannot post a review comment on ${comment.file}:${comment.line}`,
        () =>
          this.client.pulls.createReviewComment({
            owner,
            repo,
            pull_number: prNumber,
            body: comment.body,
            commit_id: context.headSha,
            path: comment.file,
            line: comment.line,
            side: comment.side
          })
      );

      published.push(this.parseComment(data, "inline", comment));
    }

    return published;
  }

  async setCheckStatus(update: CheckStatusUpdate): Promise<void> {
    const { owner, repo } = this;
    const context = await this.ensureContext();

    await this.send(
      "GITHUB_CHECK_POST_FAILED",
      `Cannot set the check status for ${owner}/${repo}#${this.prNumber}`,
      () =>
        this.client.checks.create({
          owner,
          repo,
          name: CHECK_NAME,
          head_sha: context.headSha,
          status: update.status,
          ...(update.conclusion === undefined ? {} : { conclusion: update.conclusion }),
          output: { title: update.title, summary: update.summary }
        })
    );
  }
}
