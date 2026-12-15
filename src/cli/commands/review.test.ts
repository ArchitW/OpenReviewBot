import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_ERROR, EXIT_SUCCESS, runReview } from "./review.js";

const ENV_KEYS = ["LLM_BASE_URL", "LLM_MODEL"];
const savedEnv = new Map<string, string | undefined>();

let workDir = "";
let warnSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

function writeConfig(name: string, lines: string[]): string {
  const path = join(workDir, name);
  writeFileSync(path, lines.join("\n"), "utf-8");
  return path;
}

const VALID_CONFIG = [
  "llm:",
  "  base_url: https://llm.example.com/v1",
  "  model: test-model"
];

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "openreviewbot-review-"));
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  savedEnv.clear();
  vi.restoreAllMocks();
  rmSync(workDir, { recursive: true, force: true });
});

function logged(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
}

describe("runReview", () => {
  it("builds the runtime context and reports the missing pipeline", () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    const code = runReview({ config: configPath, pr: "12", repo: "acme/api" }, {});

    expect(code).toBe(EXIT_ERROR);
    expect(logged(warnSpy)).toContain("Mode: cli");
    expect(logged(warnSpy)).toContain("Pull request: acme/api#12");
    expect(logged(errorSpy)).toContain("T-024");
  });

  it("reads the pull request from the GitHub Actions event", () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);
    const eventPath = join(workDir, "event.json");
    writeFileSync(
      eventPath,
      JSON.stringify({ pull_request: { number: 5 }, repository: { full_name: "acme/api" } }),
      "utf-8"
    );

    runReview({ config: configPath }, { GITHUB_EVENT_PATH: eventPath });

    expect(logged(warnSpy)).toContain("Mode: github_action");
    expect(logged(warnSpy)).toContain("Pull request: acme/api#5");
  });

  it("notes dry run mode", () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    runReview({ config: configPath, dryRun: true, pr: "4", repo: "acme/api" }, {});

    expect(logged(warnSpy)).toContain("Dry run: comments will not be published.");
  });

  it("exits 0 outside a pull request context", () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    const code = runReview({ config: configPath }, {});

    expect(code).toBe(EXIT_SUCCESS);
    expect(logged(warnSpy)).toContain("Not in a pull request context");
  });

  it("exits 0 when the config disables the bot", () => {
    const configPath = writeConfig("disabled.yml", ["enabled: false", ...VALID_CONFIG]);

    const code = runReview({ config: configPath }, {});

    expect(code).toBe(EXIT_SUCCESS);
    expect(logged(warnSpy)).toContain("disabled");
  });

  it("exits 1 when the LLM settings are missing", () => {
    const configPath = writeConfig("no-llm.yml", ["enabled: true"]);

    const code = runReview({ config: configPath }, {});

    expect(code).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("LLM configuration is incomplete");
  });

  it("exits 1 on an unsupported provider", () => {
    const code = runReview({ provider: "gitlab" }, {});

    expect(code).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("Unsupported provider");
  });

  it("exits 1 on an invalid report path value", () => {
    const configPath = writeConfig("valid.yml", VALID_CONFIG);

    const code = runReview({ config: configPath, logLevel: "verbose" }, {});

    expect(code).toBe(EXIT_ERROR);
    expect(logged(errorSpy)).toContain("Invalid log level");
  });
});
