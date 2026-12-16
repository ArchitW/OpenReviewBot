# OpenReviewBot

OpenReviewBot is a self-hostable AI pull request review bot. It reviews changed diff lines with any OpenAI-compatible LLM endpoint, validates and ranks findings, publishes a summary comment and inline review comments, and writes a JSON report.

It sends only the pull request diff and metadata to the configured LLM. Obvious secrets are redacted before the prompt is sent.

## Quick start

1. Add `.openreviewbot.yml` to your repository.
2. Add the workflow in `.github/workflows/openreviewbot.yml`.
3. Set these repository secrets:
   - `LLM_BASE_URL`
   - `LLM_MODEL`
   - `LLM_API_KEY`
4. Open a pull request.

Minimal `.openreviewbot.yml`:

```yaml
enabled: true

llm:
  base_url: ${LLM_BASE_URL}
  model: ${LLM_MODEL}
  api_key_env: LLM_API_KEY
  temperature: 0.1
  max_tokens: 4096
  timeout_seconds: 120

review:
  mode: diff
  max_comments: 20
  min_confidence: 0.75
  fail_on:
    - critical
```

## GitHub Action usage

Example workflow:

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

      - name: Run OpenReviewBot
        uses: your-org/openreviewbot@v1
        with:
          config: .openreviewbot.yml
          dry-run: "false"
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
          LLM_MODEL: ${{ secrets.LLM_MODEL }}
          LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
```

Action inputs:

| Input | Default | Description |
|---|---|---|
| `config` | `.openreviewbot.yml` | Path to the config file |
| `dry-run` | `"false"` | Run the review without posting comments |
| `fail-on` | `""` | Comma-separated severities that fail the job, for example `critical,high` |
| `max-comments` | `""` | Maximum number of inline comments |
| `report-path` | `openreviewbot-report.json` | Path to write the JSON report |

Required environment variables:

- `GITHUB_TOKEN`
- `LLM_BASE_URL`
- `LLM_MODEL`
- `LLM_API_KEY`

Optional environment variables:

- `OPENREVIEWBOT_LOG_LEVEL` — `debug`, `info`, `warn`, or `error`
- `OPENREVIEWBOT_DEBUG` — set `true` to enable debug logs
- `OPENREVIEWBOT_TIMEOUT_SECONDS` — positive integer LLM timeout override
- `OPENREVIEWBOT_DISABLE_TELEMETRY` — accepted for compatibility; no telemetry is sent
- `OPENREVIEWBOT_CONFIG`, `OPENREVIEWBOT_REPORT_PATH`, `OPENREVIEWBOT_DRY_RUN` — local environment overrides for action inputs

## Configuration reference

All configuration is optional except `llm.base_url` and `llm.model`. Values can use `${ENV_VAR}` placeholders. `LLM_BASE_URL` and `LLM_MODEL` are used as fallbacks when those fields are empty.

### Top level

| Option | Type | Default | Description |
|---|---|---|---|
| `enabled` | boolean | `true` | Turn the bot on or off |
| `strict` | boolean | `false` | Fail the job with exit code 1 when the LLM review fails |

### `llm`

| Option | Type | Default | Description |
|---|---|---|---|
| `provider` | string | `openai-compatible` | LLM provider type |
| `base_url` | string | required | OpenAI-compatible endpoint base URL |
| `model` | string | required | Model name |
| `api_key_env` | string | `LLM_API_KEY` | Environment variable that holds the API key |
| `temperature` | number (0–2) | `0.1` | Sampling temperature |
| `max_tokens` | positive integer | `4096` | Maximum response tokens |
| `timeout_seconds` | positive integer | `120` | Request timeout |
| `retries` | integer (0–5) | `1` | Retry count for failed requests |
| `response_format_json` | boolean | `true` | Send `response_format: { type: "json_object" }` |

The client retries once without `response_format` when an endpoint rejects that field.

### `review`

| Option | Type | Default | Description |
|---|---|---|---|
| `mode` | string | `diff` | Review mode |
| `max_comments` | integer (0–100) | `20` | Maximum inline comments |
| `min_confidence` | number (0–1) | `0.75` | Minimum finding confidence |
| `fail_on` | list of severities | `[critical]` | Publishable severities that fail the job |
| `large_pr_threshold_files` | positive integer | `50` | Large pull request file threshold |
| `large_pr_threshold_lines` | positive integer | `2000` | Large pull request line threshold |
| `max_diff_chars` | positive integer | `40000` | Maximum diff characters per prompt chunk |

### `skills`

| Option | Type | Default | Description |
|---|---|---|---|
| `summary` | boolean | `true` | Enable summary output |
| `bug_risk` | boolean | `true` | Enable bug findings |
| `security` | boolean | `true` | Enable security findings |
| `tests` | boolean | `true` | Enable test findings |
| `code_quality` | boolean | `true` | Enable quality findings |
| `performance` | boolean | `false` | Enable performance findings |
| `documentation` | boolean | `false` | Enable documentation findings |

### `paths`

| Option | Type | Default | Description |
|---|---|---|---|
| `include` | list of glob patterns | `["**/*"]` | Paths to include |
| `exclude` | list of glob patterns | lock files, `dist/**`, `build/**`, `vendor/**`, `node_modules/**`, `**/*.min.js` | Paths to exclude |

Binary files, generated files, removed files, and files without a patch are skipped.

### `comments`

| Option | Type | Default | Description |
|---|---|---|---|
| `inline` | boolean | `true` | Publish inline review comments |
| `summary` | boolean | `true` | Publish the summary comment |
| `update_existing_summary` | boolean | `true` | Update the existing summary comment through its marker |
| `include_confidence` | boolean | `true` | Include confidence in comments |
| `include_model_name` | boolean | `true` | Include the model name in the summary |

### `privacy`

| Option | Type | Default | Description |
|---|---|---|---|
| `redact_secrets` | boolean | `true` | Redact obvious secrets before sending prompts |
| `store_prompts` | boolean | `false` | Reserved for prompt artifact storage |
| `store_llm_responses` | boolean | `false` | Reserved for response artifact storage |
| `log_prompt_metadata` | boolean | `true` | Log prompt metadata in debug mode |

## CLI usage

Run a review:

```bash
openreviewbot review \
  --provider github \
  --config .openreviewbot.yml \
  --report-path openreviewbot-report.json
```

Dry run:

```bash
openreviewbot review --dry-run
```

Explicit repository and pull request:

```bash
openreviewbot review --repo owner/repo --pr 123 --config .openreviewbot.yml
```

Options:

- `--provider <provider>` — git provider (`github`)
- `--config <path>` — config file path (default `.openreviewbot.yml`)
- `--pr <number>` — pull request number
- `--repo <owner/repo>` — repository slug
- `--dry-run` — run without posting comments
- `--report-path <path>` — JSON report path (default `openreviewbot-report.json`)
- `--log-level <level>` — `debug`, `info`, `warn`, or `error`
- `--version` — print the CLI version

## Docker usage

Build the image:

```bash
docker build -t openreviewbot .
```

Run a review from the current repository:

```bash
docker run --rm \
  -e GITHUB_TOKEN \
  -e LLM_BASE_URL \
  -e LLM_MODEL \
  -e LLM_API_KEY \
  -v "$PWD:/repo" \
  openreviewbot review --pr 123 --repo owner/repo
```

## Local development

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run build
npm run build:action
```

Development watch mode for the CLI:

```bash
npm run dev
```

The test suite uses mocked GitHub API and LLM fetch responses. No live endpoint is required.

## Architecture overview

- `src/cli` — command line entry point, runtime context, and argument validation.
- `src/action` — GitHub Action entry point and input mapping.
- `src/config` — YAML loader with environment resolution and Zod validation.
- `src/git` — provider interface, GitHub REST adapter, event detection, and changed file normalization.
- `src/diff` — unified diff parsing, line mapping, path filtering, and generated/binary detection.
- `src/utils` — secret redaction utilities.
- `src/context` — prompt context assembly with per-file chunking and redaction.
- `src/llm` — OpenAI-compatible client with timeout, retry, rate-limit, and response normalization handling.
- `src/skills` — prompt templates, JSON repair, and the combined review skill runner.
- `src/findings` — fingerprinting, validation, ranking, and selection.
- `src/publisher` — summary and inline comment formatting and publication.
- `src/report` — JSON report builder and writer.
- `src/pipeline` — end-to-end orchestration, error handling, and job status rules.

The pipeline runs these stages: load config, detect the pull request, fetch changed files, filter files, parse diffs and collect commentable lines, redact secrets and build chunks, run the review skill, validate and rank findings, write the report, publish comments, and determine the final exit code.

## Contributing

1. Create a branch for the change.
2. Keep changes focused and add tests for new behavior.
3. Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` before opening a pull request.
4. Use clear commit messages that describe the intent.
