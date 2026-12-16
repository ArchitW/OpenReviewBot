import { describe, expect, it } from "vitest";
import { buildActionSetup } from "./inputs.js";

describe("buildActionSetup", () => {
  it("uses defaults when inputs and env are empty", () => {
    const setup = buildActionSetup({ env: {} });

    expect(setup.runtime).toEqual({
      mode: "cli",
      dryRun: false,
      configPath: ".openreviewbot.yml",
      reportPath: "openreviewbot-report.json",
      logLevel: "info",
      provider: "github"
    });
    expect(setup.overrides).toEqual({});
  });

  it("detects github_action mode from the runner env", () => {
    const setup = buildActionSetup({ env: { GITHUB_ACTIONS: "true" } });

    expect(setup.runtime.mode).toBe("github_action");
  });

  it("maps action inputs to runtime and config overrides", () => {
    const setup = buildActionSetup({
      config: "ci/.openreviewbot.yml",
      dryRun: "true",
      failOn: "high, critical",
      maxComments: "5",
      reportPath: "reports/out.json",
      env: { OPENREVIEWBOT_TIMEOUT_SECONDS: "60", OPENREVIEWBOT_LOG_LEVEL: "debug" }
    });

    expect(setup.runtime).toMatchObject({
      dryRun: true,
      configPath: "ci/.openreviewbot.yml",
      reportPath: "reports/out.json",
      logLevel: "debug"
    });
    expect(setup.overrides).toEqual({
      review: { fail_on: ["high", "critical"], max_comments: 5 },
      llm: { timeout_seconds: 60 }
    });
  });

  it("accepts one severity in fail-on", () => {
    const setup = buildActionSetup({ failOn: "critical", env: {} });

    expect(setup.overrides).toEqual({ review: { fail_on: ["critical"] } });
  });

  it("uses optional OPENREVIEWBOT_* environment variables", () => {
    const setup = buildActionSetup({
      env: {
        OPENREVIEWBOT_CONFIG: "env-config.yml",
        OPENREVIEWBOT_REPORT_PATH: "env-report.json",
        OPENREVIEWBOT_DRY_RUN: "true",
        OPENREVIEWBOT_DEBUG: "true"
      }
    });

    expect(setup.runtime).toMatchObject({
      configPath: "env-config.yml",
      reportPath: "env-report.json",
      dryRun: true,
      logLevel: "debug"
    });
  });

  it("prefers explicit inputs over environment values", () => {
    const setup = buildActionSetup({
      config: "input.yml",
      reportPath: "input-report.json",
      dryRun: "false",
      env: {
        OPENREVIEWBOT_CONFIG: "env-config.yml",
        OPENREVIEWBOT_REPORT_PATH: "env-report.json",
        OPENREVIEWBOT_DRY_RUN: "true"
      }
    });

    expect(setup.runtime).toMatchObject({
      configPath: "input.yml",
      reportPath: "input-report.json",
      dryRun: false
    });
  });

  it("prefers OPENREVIEWBOT_LOG_LEVEL over OPENREVIEWBOT_DEBUG", () => {
    const setup = buildActionSetup({
      env: { OPENREVIEWBOT_LOG_LEVEL: "warn", OPENREVIEWBOT_DEBUG: "true" }
    });

    expect(setup.runtime.logLevel).toBe("warn");
  });

  it("rejects an invalid fail-on severity", () => {
    expect(() => buildActionSetup({ failOn: "blocker", env: {} })).toThrow(
      /Invalid fail-on severity/
    );
    expect(() => buildActionSetup({ failOn: ",", env: {} })).toThrow(/Invalid fail-on input/);
  });

  it("rejects invalid max-comments values", () => {
    expect(() => buildActionSetup({ maxComments: "abc", env: {} })).toThrow(/Invalid max-comments/);
    expect(() => buildActionSetup({ maxComments: "101", env: {} })).toThrow(/Invalid max-comments/);
    expect(() => buildActionSetup({ maxComments: "0", env: {} }).overrides).not.toThrow();
  });

  it("rejects invalid timeout values", () => {
    expect(() =>
      buildActionSetup({ env: { OPENREVIEWBOT_TIMEOUT_SECONDS: "0" } })
    ).toThrow(/OPENREVIEWBOT_TIMEOUT_SECONDS/);
    expect(() =>
      buildActionSetup({ env: { OPENREVIEWBOT_TIMEOUT_SECONDS: "fast" } })
    ).toThrow(/OPENREVIEWBOT_TIMEOUT_SECONDS/);
  });

  it("rejects an invalid log level", () => {
    expect(() =>
      buildActionSetup({ env: { OPENREVIEWBOT_LOG_LEVEL: "verbose" } })
    ).toThrow(/Invalid log level/);
  });
});
