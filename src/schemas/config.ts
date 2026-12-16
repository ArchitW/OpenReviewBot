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
// `response_format_json` is a project extension: it lets a user turn off the
// OpenAI-compatible `response_format` field for endpoints that reject it.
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
export type ReviewMode = z.infer<typeof ReviewModeSchema>;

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
  strict: z.boolean().default(false),
  llm: LLMConfigSchema,
  review: ReviewConfigSchema.default({}),
  skills: SkillConfigSchema.default({}),
  paths: PathConfigSchema.default({}),
  comments: CommentConfigSchema.default({}),
  privacy: PrivacyConfigSchema.default({})
});
export type OpenReviewBotConfig = z.infer<typeof OpenReviewBotConfigSchema>;

// Defaults (Data Contracts §16)
// `llm` has no full default because `base_url` and `model` are required.
export const DEFAULT_CONFIG = {
  enabled: true,
  strict: false,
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
