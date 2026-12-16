import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import yaml from "js-yaml";
import {
  DEFAULT_CONFIG,
  OpenReviewBotConfigSchema,
  type OpenReviewBotConfig
} from "../schemas/config.js";

// Re-export the config contracts so existing imports from this module keep working.
export {
  CommentConfigSchema,
  DEFAULT_CONFIG,
  LLMConfigSchema,
  OpenReviewBotConfigSchema,
  PathConfigSchema,
  PrivacyConfigSchema,
  ReviewCategorySchema,
  ReviewConfigSchema,
  ReviewModeSchema,
  SeveritySchema,
  SkillConfigSchema
} from "../schemas/config.js";
export type {
  CommentConfig,
  LLMConfig,
  OpenReviewBotConfig,
  PathConfig,
  PrivacyConfig,
  ReviewCategory,
  ReviewConfig,
  ReviewMode,
  Severity,
  SkillConfig
} from "../schemas/config.js";

const ENV_PLACEHOLDER = /^\$\{([^}]+)\}$/;

export type Environment = Record<string, string | undefined>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveEnvVars(obj: unknown, env: Environment): unknown {
  if (typeof obj === "string") {
    return obj.replace(/\$\{([^}]+)\}/g, (_match, envVar: string) => {
      return env[envVar] ?? `\${${envVar}}`;
    });
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => resolveEnvVars(item, env));
  }
  if (obj && typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = resolveEnvVars(value, env);
    }
    return result;
  }
  return obj;
}

function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      target[key] &&
      typeof target[key] === "object" &&
      !Array.isArray(target[key])
    ) {
      result[key] = deepMerge(target[key] as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Resolve a required LLM setting.
 * The value can come from the config file, an unresolved ${VAR} placeholder, or
 * the fallback environment variable.
 */
function resolveRequiredSetting(
  value: unknown,
  fallbackEnvVar: string,
  env: Environment
): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) {
    const trimmed = value.trim();
    const placeholder = ENV_PLACEHOLDER.exec(trimmed);
    if (!placeholder) {
      return trimmed;
    }
    const envValue = env[placeholder[1] ?? ""];
    if (envValue && envValue.length > 0) {
      return envValue;
    }
  }

  const fallback = env[fallbackEnvVar];
  return fallback && fallback.length > 0 ? fallback : undefined;
}

/**
 * Load and validate the OpenReviewBot config.
 *
 * The config file is optional. Required LLM settings can come from the config
 * file, from ${VAR} placeholders, or from LLM_BASE_URL and LLM_MODEL.
 */
export function loadConfig(
  configPath: string,
  overrides: Record<string, unknown> = {},
  env: Environment = process.env
): OpenReviewBotConfig {
  let config: Record<string, unknown> = {};

  try {
    const fullPath = resolve(process.cwd(), configPath);
    const content = readFileSync(fullPath, "utf-8");
    const parsed: unknown = yaml.load(content);
    config = isRecord(parsed) ? parsed : {};
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code !== "ENOENT") {
      throw new Error(`Failed to read config: ${err.message ?? String(error)}`);
    }
    // Config file not found. The LLM settings can still come from env vars.
  }

  // Resolve environment variables
  const resolved = resolveEnvVars(config, env);
  config = isRecord(resolved) ? resolved : {};

  // Apply defaults, then overrides
  const withDefaults = deepMerge({ ...DEFAULT_CONFIG, llm: {} }, config);
  const merged = deepMerge(withDefaults, overrides);

  // Fill required LLM settings from the environment when the config leaves them empty
  const llm = isRecord(merged["llm"]) ? { ...merged["llm"] } : {};
  const baseUrl = resolveRequiredSetting(llm["base_url"], "LLM_BASE_URL", env);
  const model = resolveRequiredSetting(llm["model"], "LLM_MODEL", env);

  const missing: string[] = [];
  if (!baseUrl) {
    missing.push("llm.base_url (or LLM_BASE_URL)");
  }
  if (!model) {
    missing.push("llm.model (or LLM_MODEL)");
  }
  if (missing.length > 0) {
    throw new Error(`LLM configuration is incomplete. Missing: ${missing.join(", ")}`);
  }

  llm["base_url"] = baseUrl;
  llm["model"] = model;
  merged["llm"] = llm;

  // Validate
  const result = OpenReviewBotConfigSchema.safeParse(merged);
  if (!result.success) {
    const errors = result.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ");
    throw new Error(`Config validation failed: ${errors}`);
  }

  return result.data;
}
