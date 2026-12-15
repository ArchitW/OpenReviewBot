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

function resolveEnvVars(obj: unknown): unknown {
  if (typeof obj === "string") {
    return obj.replace(/\$\{([^}]+)\}/g, (_match, envVar: string) => {
      return process.env[envVar] ?? `\${${envVar}}`;
    });
  }
  if (Array.isArray(obj)) {
    return obj.map(resolveEnvVars);
  }
  if (obj && typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = resolveEnvVars(value);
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

export function loadConfig(
  configPath: string,
  overrides: Record<string, unknown> = {}
): OpenReviewBotConfig {
  let config: Record<string, unknown> = {};

  try {
    const fullPath = resolve(process.cwd(), configPath);
    const content = readFileSync(fullPath, "utf-8");
    config = yaml.load(content) as Record<string, unknown>;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code !== "ENOENT") {
      throw new Error(`Failed to read config: ${err.message ?? String(error)}`);
    }
    // Config file not found, use defaults
  }

  // Resolve environment variables
  config = resolveEnvVars(config) as Record<string, unknown>;

  // Apply defaults
  const merged = deepMerge({ ...DEFAULT_CONFIG, llm: {} }, config);

  // Apply overrides
  const finalConfig = deepMerge(merged, overrides);

  // Validate
  const result = OpenReviewBotConfigSchema.safeParse(finalConfig);
  if (!result.success) {
    const errors = result.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ");
    throw new Error(`Config validation failed: ${errors}`);
  }

  // Check required fields
  if (!result.data.llm.base_url || !result.data.llm.model) {
    throw new Error(
      "LLM configuration requires base_url and model (set via config or LLM_BASE_URL/LLM_MODEL env vars)"
    );
  }

  return result.data;
}
