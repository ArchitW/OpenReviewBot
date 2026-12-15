import { z } from "zod";

// Runtime Mode
export const RuntimeModeSchema = z.enum(["github_action", "cli"]);
export type RuntimeMode = z.infer<typeof RuntimeModeSchema>;

// Log Level
export const LogLevelSchema = z.enum(["debug", "info", "warn", "error"]);
export type LogLevel = z.infer<typeof LogLevelSchema>;

// Provider
export const RuntimeProviderSchema = z.enum(["github"]);
export type RuntimeProvider = z.infer<typeof RuntimeProviderSchema>;

// Runtime Context
export const RuntimeContextSchema = z.object({
  mode: RuntimeModeSchema,
  dryRun: z.boolean().default(false),
  configPath: z.string().default(".openreviewbot.yml"),
  reportPath: z.string().default("openreviewbot-report.json"),
  logLevel: LogLevelSchema.default("info"),
  provider: RuntimeProviderSchema.default("github")
});
export type RuntimeContext = z.infer<typeof RuntimeContextSchema>;
