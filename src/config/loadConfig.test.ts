import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, loadConfig } from "./loadConfig.js";

const ENV_KEYS = ["LLM_BASE_URL", "LLM_MODEL", "LLM_API_KEY", "TEST_BASE_URL", "TEST_MODEL"];
const savedEnv = new Map<string, string | undefined>();

let workDir = "";

function writeConfig(name: string, content: string): string {
  const path = join(workDir, name);
  writeFileSync(path, content, "utf-8");
  return path;
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "openreviewbot-config-"));
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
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
  rmSync(workDir, { recursive: true, force: true });
});

describe("loadConfig", () => {
  it("parses a valid config file", () => {
    const path = writeConfig(
      "valid.yml",
      [
        "enabled: false",
        "llm:",
        "  base_url: https://llm.example.com/v1",
        "  model: test-model",
        "  temperature: 0.3",
        "review:",
        "  min_confidence: 0.9",
        "  fail_on:",
        "    - high",
        "    - critical",
        "paths:",
        "  include:",
        '    - "src/**"'
      ].join("\n")
    );

    const config = loadConfig(path);

    expect(config.enabled).toBe(false);
    expect(config.llm.base_url).toBe("https://llm.example.com/v1");
    expect(config.llm.model).toBe("test-model");
    expect(config.llm.temperature).toBe(0.3);
    expect(config.review.min_confidence).toBe(0.9);
    expect(config.review.fail_on).toEqual(["high", "critical"]);
    expect(config.paths.include).toEqual(["src/**"]);
  });

  it("uses env vars and defaults when the config file is missing", () => {
    process.env["LLM_BASE_URL"] = "http://localhost:11434/v1";
    process.env["LLM_MODEL"] = "local-model";

    const config = loadConfig(join(workDir, "does-not-exist.yml"));

    expect(config.llm.base_url).toBe("http://localhost:11434/v1");
    expect(config.llm.model).toBe("local-model");
    expect(config.enabled).toBe(true);
    expect(config.review.mode).toBe("diff");
    expect(config.review.max_comments).toBe(20);
    expect(config.review.min_confidence).toBe(0.75);
    expect(config.review.fail_on).toEqual(["critical"]);
    expect(config.skills.code_quality).toBe(true);
    expect(config.skills.performance).toBe(false);
    expect(config.privacy.redact_secrets).toBe(true);
  });

  it("treats an empty config file as missing settings", () => {
    const path = writeConfig("empty.yml", "");
    process.env["LLM_BASE_URL"] = "http://localhost:8000/v1";
    process.env["LLM_MODEL"] = "empty-file-model";

    const config = loadConfig(path);

    expect(config.llm.base_url).toBe("http://localhost:8000/v1");
    expect(config.llm.model).toBe("empty-file-model");
    expect(config.review.max_comments).toBe(DEFAULT_CONFIG.review.max_comments);
  });

  it("rejects a config with out-of-range values", () => {
    const path = writeConfig(
      "invalid.yml",
      ["llm:", "  base_url: https://llm.example.com/v1", "  model: test-model", "review:", "  min_confidence: 2"].join("\n")
    );

    expect(() => loadConfig(path)).toThrow(/Config validation failed/);
    expect(() => loadConfig(path)).toThrow(/review\.min_confidence/);
  });

  it("rejects unknown enum values", () => {
    const path = writeConfig(
      "bad-enum.yml",
      ["llm:", "  base_url: https://llm.example.com/v1", "  model: test-model", "review:", "  fail_on:", "    - blocker"].join("\n")
    );

    expect(() => loadConfig(path)).toThrow(/Config validation failed/);
    expect(() => loadConfig(path)).toThrow(/review\.fail_on/);
  });

  it("resolves ${VAR} references in config values", () => {
    process.env["TEST_BASE_URL"] = "https://resolved.example.com/v1";
    process.env["TEST_MODEL"] = "resolved-model";
    const path = writeConfig(
      "env-placeholder.yml",
      ["llm:", "  base_url: ${TEST_BASE_URL}", "  model: ${TEST_MODEL}"].join("\n")
    );

    const config = loadConfig(path);

    expect(config.llm.base_url).toBe("https://resolved.example.com/v1");
    expect(config.llm.model).toBe("resolved-model");
  });

  it("falls back to LLM_BASE_URL and LLM_MODEL when placeholders are unresolved", () => {
    process.env["LLM_BASE_URL"] = "https://fallback.example.com/v1";
    process.env["LLM_MODEL"] = "fallback-model";
    const path = writeConfig(
      "unresolved.yml",
      ["llm:", "  base_url: ${UNSET_BASE_URL}", "  model: ${UNSET_MODEL}", "  temperature: 0.2"].join("\n")
    );

    const config = loadConfig(path);

    expect(config.llm.base_url).toBe("https://fallback.example.com/v1");
    expect(config.llm.model).toBe("fallback-model");
    expect(config.llm.temperature).toBe(0.2);
  });

  it("applies defaults to omitted sections", () => {
    const path = writeConfig(
      "minimal.yml",
      ["llm:", "  base_url: https://llm.example.com/v1", "  model: test-model"].join("\n")
    );

    const config = loadConfig(path);

    expect(config.review).toEqual(DEFAULT_CONFIG.review);
    expect(config.skills).toEqual(DEFAULT_CONFIG.skills);
    expect(config.paths).toEqual(DEFAULT_CONFIG.paths);
    expect(config.comments).toEqual(DEFAULT_CONFIG.comments);
    expect(config.privacy).toEqual(DEFAULT_CONFIG.privacy);
  });

  it("throws a descriptive error when required LLM settings are missing", () => {
    const path = writeConfig("no-llm.yml", "enabled: true");

    expect(() => loadConfig(path)).toThrow(/LLM configuration is incomplete/);
    expect(() => loadConfig(path)).toThrow(/llm\.base_url \(or LLM_BASE_URL\)/);
    expect(() => loadConfig(path)).toThrow(/llm\.model \(or LLM_MODEL\)/);
  });

  it("applies overrides after the config file and defaults", () => {
    const path = writeConfig(
      "overrides.yml",
      ["llm:", "  base_url: https://from-file.example.com/v1", "  model: file-model", "review:", "  max_comments: 5"].join("\n")
    );

    const config = loadConfig(path, {
      llm: { base_url: "https://from-override.example.com/v1" },
      review: { max_comments: 7 }
    });

    expect(config.llm.base_url).toBe("https://from-override.example.com/v1");
    expect(config.llm.model).toBe("file-model");
    expect(config.review.max_comments).toBe(7);
  });

  it("reports malformed YAML with the file error", () => {
    const path = writeConfig("malformed.yml", "llm: [unclosed");

    expect(() => loadConfig(path)).toThrow(/Failed to read config/);
  });

  it("does not read the API key from the config file", () => {
    const path = writeConfig(
      "key.yml",
      ["llm:", "  base_url: https://llm.example.com/v1", "  model: test-model", "  api_key_env: CUSTOM_KEY"].join("\n")
    );

    const config = loadConfig(path);

    expect(config.llm.api_key_env).toBe("CUSTOM_KEY");
    expect(Object.keys(config.llm)).not.toContain("api_key");
  });
});
