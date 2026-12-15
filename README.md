# OpenReviewBot

A self-hostable AI pull request review bot. It reads a pull request diff, sends it to a local or OpenAI-compatible LLM, and posts a summary comment plus inline findings.

OpenReviewBot runs as a GitHub Action or from a CLI. You keep control of the model endpoint and the prompt. No telemetry is sent by default.

## Status

This project is at the start of its MVP build. Part of the foundation exists. The review pipeline does not run yet.

| Area | State |
|---|---|
| TypeScript build, lint, test tooling | Done |
| Zod schemas for all data contracts | Done |
| Config loader | Done |
| CLI entry point | Stub |
| GitHub provider adapter | Planned |
| LLM client | Planned |
| Prompt templates and JSON repair | Planned |
| Skill runner and finding validation | Planned |
| Comment publishing | Planned |
| JSON report and job status | Planned |
| GitHub Action packaging | Planned |
| Docker image | Planned |
| Unit and integration tests | Planned |

Do not use this project on live pull requests until the review pipeline and comment publishing are complete.

## Why

Hosted AI review services charge per seat and per review. Many teams cannot send source code to a third-party service. OpenReviewBot gives you the same workflow with your own model:

- **Bring your own model.** Use Ollama, vLLM, LocalAI, LiteLLM, LM Studio, OpenRouter, or any gateway that speaks the OpenAI `/v1/chat/completions` API.
- **Diff only.** The bot reads the changed lines of the pull request. It does not index your repository.
- **One LLM call per review.** The combined review skill returns the summary and all findings in a single structured response.
- **Comments you can act on.** Every finding names a file, a line, a severity, and a suggested fix.
- **Fail the build only when it matters.** By default, only `critical` findings fail the job.
- **Secrets stay out of prompts.** Secret redaction is on by default.

## Requirements

- Node.js 20 or later.
- A model endpoint that supports `POST /v1/chat/completions` and returns JSON.
- A GitHub token with `pull-requests: write` permission for comment publishing.

## How it works

1. A GitHub Action trigger, or a CLI command, starts the run.
2. The runtime stage loads the config file and applies defaults.
3. The bot detects the pull request context: owner, repo, number, base SHA, head SHA.
4. The bot fetches the changed files and their patches from the GitHub API.
5. The path filter removes lock files, generated files, and binary files.
6. The diff parser builds a map of commentable lines. Only added or modified lines on the new side are commentable.
7. Secret redaction removes API keys, tokens, private keys, and JWTs from the diff text.
8. The context builder assembles the review prompt. Large diffs are split by file.
9. The LLM client sends one request and normalizes the response.
10. The finding parser validates the JSON, then validates each finding against the schema and the commentable line map.
11. Findings are ranked, deduplicated by fingerprint, and capped by `max_comments`.
12. The publisher creates or updates the summary comment and posts inline comments.
13. The bot writes a JSON report and sets the job status from `review.fail_on`.

## Quick start

These steps describe the intended MVP flow. The CLI and the Action are not complete yet.

### GitHub Action

Create `.github/workflows/openreviewbot.yml`:

```yaml
name: OpenReviewBot
on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read
  pull-requests: write
  checks: write

jobs:
  openreviewbot:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: your-org/openreviewbot@v1
        with:
          config: .openreviewbot.yml
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
          LLM_MODEL: ${{ secrets.LLM_MODEL }}
          LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
```

Add the three `LLM_*` values as repository secrets. `GITHUB_TOKEN` is provided by GitHub.

### CLI

```bash
openreviewbot review \
  --provider github \
  --config .openreviewbot.yml \
  --report-path openreviewbot-report.json
```

Select the pull request from the current environment, or name it:

```bash
openreviewbot review --repo owner/repo --pr 123
```

### Dry run

A dry run fetches the pull request, runs the review, writes the report, and prints the summary. It does not post comments and does not fail the job.

```bash
openreviewbot review --dry-run
```

## Configuration

The config file is optional. Defaults apply to every key except `llm.base_url` and `llm.model`.

File name: `.openreviewbot.yml`

### Minimal config

```yaml
llm:
  base_url: ${LLM_BASE_URL}
  model: ${LLM_MODEL}
```

`${VAR}` references are replaced with environment values at load time.

### Full config

```yaml
enabled: true

llm:
  provider: openai-compatible
  base_url: ${LLM_BASE_URL}
  model: ${LLM_MODEL}
  api_key_env: LLM_API_KEY
  temperature: 0.1
  max_tokens: 4096
  timeout_seconds: 120
  retries: 1
  response_format_json: true

review:
  mode: diff
  max_comments: 20
  min_confidence: 0.75
  fail_on:
    - critical
  large_pr_threshold_files: 50
  large_pr_threshold_lines: 2000
  max_diff_chars: 40000

skills:
  summary: true
  bug_risk: true
  security: true
  tests: true
  code_quality: true
  performance: false
  documentation: false

paths:
  include:
    - "**/*"
  exclude:
    - "**/*.lock"
    - "**/package-lock.json"
    - "**/yarn.lock"
    - "**/pnpm-lock.yaml"
    - "dist/**"
    - "build/**"
    - "vendor/**"
    - "node_modules/**"
    - "**/*.min.js"

comments:
  inline: true
  summary: true
  update_existing_summary: true
  include_confidence: true
  include_model_name: true

privacy:
  redact_secrets: true
  store_prompts: false
  store_llm_responses: false
  log_prompt_metadata: true
```

### Reference

#### `llm`

| Key | Type | Default | Meaning |
|---|---|---|---|
| `provider` | `openai-compatible` | `openai-compatible` | Endpoint protocol. This is the only MVP value. |
| `base_url` | string | none, required | Base URL of the endpoint, for example `https://llm.example.com/v1`. |
| `model` | string | none, required | Model name, for example `qwen2.5-coder-32b`. |
| `api_key_env` | string | `LLM_API_KEY` | Name of the environment variable that holds the API key. The key is never stored in the config file. |
| `temperature` | number, 0 to 2 | `0.1` | Sampling temperature. Keep it low for review. |
| `max_tokens` | integer | `4096` | Response token limit. |
| `timeout_seconds` | integer | `120` | Request timeout. |
| `retries` | integer, 0 to 5 | `1` | Retry count for failed requests. |
| `response_format_json` | boolean | `true` | Send `response_format: json_object`. Turn it off for endpoints that reject the field. |

#### `review`

| Key | Type | Default | Meaning |
|---|---|---|---|
| `mode` | `diff` | `diff` | Review mode. Diff only in the MVP. |
| `max_comments` | integer, 0 to 100 | `20` | Cap on published inline comments. |
| `min_confidence` | number, 0 to 1 | `0.75` | Findings below this confidence are dropped. |
| `fail_on` | severity list | `["critical"]` | Severities that fail the job. |
| `large_pr_threshold_files` | integer | `50` | File count that marks a pull request as large. |
| `large_pr_threshold_lines` | integer | `2000` | Changed line count that marks a pull request as large. |
| `max_diff_chars` | integer | `40000` | Diff size that starts file-based chunking. |

Severity values: `low`, `medium`, `high`, `critical`.

#### `skills`

| Key | Default | Skill |
|---|---|---|
| `summary` | `true` | Change summary and reviewer focus |
| `bug_risk` | `true` | Logic errors and edge cases |
| `security` | `true` | Injection, secrets, auth, unsafe input |
| `tests` | `true` | Missing or weak test coverage |
| `code_quality` | `true` | Readability, duplication, dead code |
| `performance` | `false` | Hot paths and needless work |
| `documentation` | `false` | Missing or stale docs |

The MVP sends one combined request that covers the enabled skills. It does not run the skills as separate calls.

#### `paths`

| Key | Default | Meaning |
|---|---|---|
| `include` | `["**/*"]` | Glob patterns to review. |
| `exclude` | lock files, `dist/**`, `build/**`, `vendor/**`, `node_modules/**`, `**/*.min.js` | Glob patterns to skip. |

#### `comments`

| Key | Default | Meaning |
|---|---|---|
| `inline` | `true` | Post inline comments on findings. |
| `summary` | `true` | Post the summary comment. |
| `update_existing_summary` | `true` | Update the previous summary instead of adding a new one. |
| `include_confidence` | `true` | Show the confidence value in the comment. |
| `include_model_name` | `true` | Show the model name in the summary. |

#### `privacy`

| Key | Default | Meaning |
|---|---|---|
| `redact_secrets` | `true` | Redact secrets from diff text before the LLM call. |
| `store_prompts` | `false` | Keep prompt text in the report. |
| `store_llm_responses` | `false` | Keep raw LLM responses in the report. |
| `log_prompt_metadata` | `true` | Log prompt size and version, not prompt text. |

## Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `GITHUB_TOKEN` | Yes | Reads pull request data and posts comments. |
| `LLM_BASE_URL` | Yes, unless set in config | Endpoint base URL. |
| `LLM_MODEL` | Yes, unless set in config | Model name. |
| `LLM_API_KEY` | Depends on the endpoint | API key. Use `dummy` for local endpoints without auth. |
| `OPENREVIEWBOT_LOG_LEVEL` | No | Log level: `debug`, `info`, `warn`, `error`. |
| `OPENREVIEWBOT_DEBUG` | No | Extra diagnostic output. |

The `OPENREVIEWBOT_*` variables are part of the planned CLI work.

## Output

### Summary comment

The bot posts one summary comment and changes it on later runs. It finds its own comment by marker.

```markdown
<!-- openreviewbot-summary -->

## OpenReviewBot Review Summary

**Risk level:** Medium
**Model:** qwen2.5-coder-32b
**Files reviewed:** 4
**Findings:** 3

### Summary
This PR adds password reset functionality and changes authentication token handling.

### Changed areas
- Authentication
- Email notification flow

### Recommended reviewer focus
- Token expiry validation
- Abuse prevention
- Test coverage for invalid tokens

### Findings overview
| Severity | Category | File | Line | Title |
|---|---|---|---:|---|
| High | Security | `src/auth/reset.ts` | 87 | Token expiry is not checked |
```

### Inline comments

```markdown
**OpenReviewBot finding — Security / High**

The password reset token appears to be accepted without validating expiry.

**Suggestion:** Check the token expiration timestamp before allowing password reset.

Confidence: 0.91
```

Inline comments go only on added or modified lines on the new side of the diff. Findings on removed lines are reported in the summary.

### JSON report

Every run writes `openreviewbot-report.json`, including dry runs.

```json
{
  "tool": "OpenReviewBot",
  "version": "0.1.0",
  "provider": "github",
  "repository": "owner/repo",
  "pull_request": 123,
  "pr_title": "Add password reset flow",
  "head_sha": "def456",
  "model": "qwen2.5-coder-32b",
  "risk_level": "medium",
  "summary": {
    "risk_level": "medium",
    "text": "This PR adds password reset functionality.",
    "changed_areas": ["auth", "email"],
    "review_focus": ["token expiry", "rate limiting"],
    "test_observations": ["Expiry tests are missing."]
  },
  "stats": {
    "files_changed": 5,
    "files_reviewed": 4,
    "files_skipped": 1,
    "diff_chars": 18700,
    "findings_total": 4,
    "findings_valid": 3,
    "findings_published": 3
  },
  "skipped_files": [
    { "path": "package-lock.json", "reason": "Excluded by path rule." }
  ],
  "findings": [],
  "published_comments": [],
  "errors": [],
  "created_at": "2026-01-01T10:30:00.000Z"
}
```

Upload the report as an Action artifact if you want to keep a review history.

### Job status

The job fails when a finding matches `review.fail_on`. The default is `critical` only, so a `high` finding adds a comment but does not block a merge.

## Self-hosting a model

Any endpoint that implements `POST /v1/chat/completions` works. Run your own stack and expose it to the Action:

```
GitHub Action
     |
     v
Cloudflare Tunnel
     |
     v
vLLM / LocalAI / LiteLLM / Ollama
     |
     v
OpenAI-compatible /v1/chat/completions
```

Example:

```yaml
llm:
  base_url: https://llm.example.com/v1
  model: qwen2.5-coder-32b
  api_key_env: LLM_API_KEY
```

The MVP does not support the native Ollama API. Use the OpenAI-compatible endpoint that Ollama provides.

## Docker

Planned, not built yet. The intended use:

```bash
docker run --rm \
  -e GITHUB_TOKEN=... \
  -e LLM_BASE_URL=https://llm.example.com/v1 \
  -e LLM_MODEL=qwen2.5-coder-32b \
  -e LLM_API_KEY=dummy \
  -v "$PWD:/repo" \
  openreviewbot review --pr 123
```

## Security

- Secrets never enter the config file. `llm.api_key_env` names the environment variable to read.
- Secret redaction runs before prompt construction. It removes API keys, bearer tokens, JWTs, and private key blocks.
- Prompts and responses are not stored by default.
- The bot has no telemetry.
- The GitHub token needs only `contents: read` and `pull-requests: write`.

## Project layout

```
src/
  cli/           Command line entry point
  config/        Config loading, defaults, and validation
  schemas/       Zod contracts for runtime, config, git, diff, llm,
                 skills, findings, comments, reports, and errors
```

Planned: `git/`, `diff/`, `llm/`, `pipeline/`, `publish/`, `report/`, `action/`.

## Development

```bash
npm install          # Install dependencies
npm run build        # Compile TypeScript to dist/
npm run typecheck    # Type check without output
npm run lint         # ESLint
npm run format       # Prettier
npm test             # Vitest
npm run test:coverage
```

Known issue: `npm run lint` fails on `*.test.ts` files. `tsconfig.json` excludes tests, but `eslint.config.js` loads `project: ./tsconfig.json`. The fix is a separate `tsconfig.eslint.json` that includes test files.

## Scope

In the MVP:

- GitHub only.
- OpenAI-compatible `/v1/chat/completions` only.
- Diff-only review. No repository-wide retrieval.
- One combined review call.
- Summary comment and inline comments.
- JSON report.

Out of the MVP:

- GitLab, Bitbucket, and Azure DevOps.
- Auto-fix commits.
- Web dashboard, billing, and user management.
- Dependency vulnerability scanning.
- IDE plugin.
- Fine-tuning.

## Documentation

The design documents are local workspace files. They are not published in the repository.

| Document | Content |
|---|---|
| `docs/01-brd.md` | Business requirements |
| `docs/02-prd.md` | Product requirements and module design |
| `docs/03-srs.md` | Runtime flow, config, stages, and publishing |
| `docs/04-data-contracts.md` | Schemas and API contracts |
| `docs/05-prompt-contracts.md` | Prompt text and response contract |

## License

MIT
