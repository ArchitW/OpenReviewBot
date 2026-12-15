import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import yaml from "js-yaml";
import { z } from "zod";

// Severity and Category enums
export const SeveritySchema = z.enum(["low", "medium", "high", "critical"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const ReviewCategorySchema = z.enum([
  "bug",
  "security",
  "test",
  "quality",
  "performance",
  "docs"
]);
export type ReviewCategory = z.infer<typeof ReviewCategorySchema>;

// LLM Config
export const LLMConfigSchema = z.object({
  provider: z.enum(["openai-compatible"]).default("openai-compatible"),
  base_url: z.string().min(1),
  model: z.string().min(1),
  api_key_env: z.string().default("LLM_API_KEY"),
  temperature: z.number().min(0).max(2).default(0.1),
  max_tokens: z.number().int().positive().default(4096),
  timeout_seconds: z.number().int().positive().default(120),
  retries: z.number().int().min(0).max(5).default(1),
  response_format_json: z.boolean().default(true)
});
export type LLMConfig = z.infer<typeof LLMConfigSchema>;

// Review Config
export const ReviewModeSchema = z.enum(["diff"]);
export const ReviewConfigSchema = z.object({
  mode: ReviewModeSchema.default("diff"),
  max_comments: z.number().int().min(0).max(100).default(20),
  min_confidence: z.number().min(0).max(1).default(0.75),
  fail_on: z.array(SeveritySchema).default(["critical"]),
  large_pr_threshold_files: z.number().int().positive().default(50),
  large_pr_threshold_lines: z.number().int().positive().default(2000),
  max_diff_chars: z.number().int().positive().default(40000)
});
export type ReviewConfig = z.infer<typeof ReviewConfigSchema>;

// Skill Config
export const SkillConfigSchema = z.object({
  summary: z.boolean().default(true),
  bug_risk: z.boolean().default(true),
  security: z.boolean().default(true),
  tests: z.boolean().default(true),
  code_quality: z.boolean().default(true),
  performance: z.boolean().default(false),
  documentation: z.boolean().default(false)
});
export type SkillConfig = z.infer<typeof SkillConfigSchema>;

// Path Config
export const PathConfigSchema = z.object({
  include: z.array(z.string()).default(["**/*"]),
  exclude: z.array(z.string()).default([
    "**/*.lock",
    "**/package-lock.json",
    "**/yarn.lock",
    "**/pnpm-lock.yaml",
    "dist/**",
    "build/**",
    "vendor/**",
    "node_modules/**",
    "**/*.min.js"
  ])
});
export type PathConfig = z.infer<typeof PathConfigSchema>;

// Comment Config
export const CommentConfigSchema = z.object({
  inline: z.boolean().default(true),
  summary: z.boolean().default(true),
  update_existing_summary: z.boolean().default(true),
  include_confidence: z.boolean().default(true),
  include_model_name: z.boolean().default(true)
});
export type CommentConfig = z.infer<typeof CommentConfigSchema>;

// Privacy Config
export const PrivacyConfigSchema = z.object({
  redact_secrets: z.boolean().default(true),
  store_prompts: z.boolean().default(false),
  store_llm_responses: z.boolean().default(false),
  log_prompt_metadata: z.boolean().default(true)
});
export type PrivacyConfig = z.infer<typeof PrivacyConfigSchema>;

// Complete Config
export const OpenReviewBotConfigSchema = z.object({
  enabled: z.boolean().default(true),
  llm: LLMConfigSchema,
  review: ReviewConfigSchema.default({}),
  skills: SkillConfigSchema.default({}),
  paths: PathConfigSchema.default({}),
  comments: CommentConfigSchema.default({}),
  privacy: PrivacyConfigSchema.default({})
});
export type OpenReviewBotConfig = z.infer<typeof OpenReviewBotConfigSchema>;

// Defaults
export const DEFAULT_CONFIG = {
  enabled: true,
  review: {
    mode: "diff" as const,
    max_comments: 20,
    min_confidence: 0.75,
    fail_on: ["critical"] as Severity[],
    large_pr_threshold_files: 50,
    large_pr_threshold_lines: 2000,
    max_diff_chars: 40000
  },
  skills: {
    summary: true,
    bug_risk: true,
    security: true,
    tests: true,
    code_quality: true,
    performance: false,
    documentation: false
  },
  paths: {
    include: ["**/*"],
    exclude: [
      "**/*.lock",
      "**/package-lock.json",
      "**/yarn.lock",
      "**/pnpm-lock.yaml",
      "dist/**",
      "build/**",
      "vendor/**",
      "node_modules/**",
      "**/*.min.js"
    ]
  },
  comments: {
    inline: true,
    summary: true,
    update_existing_summary: true,
    include_confidence: true,
    include_model_name: true
  },
  privacy: {
    redact_secrets: true,
    store_prompts: false,
    store_llm_responses: false,
    log_prompt_metadata: true
  }
};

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

function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === "object" && !Array.isArray(value) && target[key] && typeof target[key] === "object" && !Array.isArray(target[key])) {
      result[key] = deepMerge(target[key] as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function loadConfig(configPath: string, overrides: Record<string, unknown> = {}): OpenReviewBotConfig {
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
    const errors = result.error.errors.map(e => `${e.path.join(".")}: ${e.message}`).join("; ");
    throw new Error(`Config validation failed: ${errors}`);
  }

  // Check required fields
  if (!result.data.llm.base_url || !result.data.llm.model) {
    throw new Error("LLM configuration requires base_url and model (set via config or LLM_BASE_URL/LLM_MODEL env vars)");
  }

  return result.data;
}
