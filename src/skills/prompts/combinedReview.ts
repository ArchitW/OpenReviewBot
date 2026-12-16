import type { SkillConfig } from "../../schemas/config.js";
import type { CommentableLine } from "../../schemas/diff.js";
import type { PullRequestContext, ReviewableFile } from "../../schemas/git.js";
import { buildBaseSystemPrompt, PROMPT_VERSION } from "./base.js";

export interface PromptBuildInput {
  pr: PullRequestContext;
  files: ReviewableFile[];
  commentableLines: CommentableLine[];
  diffText: string;
  enabledCategories: string[];
  chunk?: {
    index: number;
    total: number;
  };
}

export interface BuiltPrompt {
  system: string;
  user: string;
}

const SKILL_CATEGORY_MAP: Array<{ key: keyof SkillConfig; category: string; label: string }> = [
  { key: "bug_risk", category: "bug", label: "bug" },
  { key: "security", category: "security", label: "security" },
  { key: "tests", category: "test", label: "test" },
  { key: "performance", category: "performance", label: "performance" },
  { key: "code_quality", category: "quality", label: "quality" },
  { key: "documentation", category: "docs", label: "docs" }
];

/** Map the configured skills to the enabled finding categories. */
export function getEnabledCategories(skills: SkillConfig): string[] {
  return SKILL_CATEGORY_MAP.filter((entry) => skills[entry.key]).map((entry) => entry.category);
}

function formatChangedFiles(files: ReviewableFile[]): string {
  if (files.length === 0) {
    return "(none)";
  }
  return files
    .map((file) => {
      const language = file.language ?? "Unknown";
      return `- ${file.path} | ${file.status} | +${file.additions} -${file.deletions} | ${language}`;
    })
    .join("\n");
}

function formatCommentableLines(lines: CommentableLine[]): string {
  if (lines.length === 0) {
    return "(none)";
  }

  const grouped = new Map<string, string[]>();
  for (const line of lines) {
    const entries = grouped.get(line.file) ?? [];
    entries.push(`${line.line}: ${line.content}`);
    grouped.set(line.file, entries);
  }

  return [...grouped.entries()]
    .map(([file, entries]) => `File: ${file}\n${entries.join("\n")}`)
    .join("\n\n");
}

/**
 * Build the combined review user prompt (Prompt Contracts 6).
 */
export function buildCombinedUserPrompt(input: PromptBuildInput): string {
  const categories = input.enabledCategories.length > 0 ? input.enabledCategories.join(", ") : "(none)";
  const lines = [
    "Review this pull request diff.",
    "",
    "You must produce:",
    "1. A concise summary.",
    "2. A risk level.",
    "3. Reviewer focus areas.",
    "4. Test observations.",
    "5. High-confidence actionable findings.",
    "",
    "Only create findings for issues clearly visible in the diff.",
    "",
    "Enabled review categories:",
    categories,
    ""
  ];

  if (input.chunk !== undefined) {
    lines.push(
      `Chunk:` ,
      `${input.chunk.index} of ${input.chunk.total}`,
      "",
      "Important:",
      "This is a partial diff. Do not make findings that require seeing other chunks.",
      ""
    );
  }

  lines.push(
    "PR Title:",
    input.pr.title,
    "",
    "PR Description:",
    input.pr.body ?? "",
    "",
    "Changed Files:",
    formatChangedFiles(input.files),
    "",
    "Commentable Lines:",
    formatCommentableLines(input.commentableLines),
    "",
    "Unified Diff:",
    "```diff",
    input.diffText,
    "```",
    "",
    "Finding rules:",
    "- Each finding must target a line from Commentable Lines.",
    "- Use the exact file path from Commentable Lines.",
    "- Use the exact line number from Commentable Lines.",
    "- Prefer no finding over a weak or speculative finding.",
    "- Do not create findings for formatting, naming, or style unless it creates a correctness, security, or maintainability risk.",
    "- Do not duplicate findings.",
    "- Keep messages short and specific.",
    "- The suggestion must be directly actionable.",
    "- Confidence must be between 0 and 1.",
    "- Use confidence >= 0.75 only when the issue is clear.",
    "- Do not include findings with confidence below 0.75.",
    "",
    "Confidence guidance:",
    "- 0.95: obvious and directly shown",
    "- 0.85: very likely based on changed code",
    "- 0.75: likely but may depend on minor missing context",
    "",
    "Severity guidance:",
    "- critical: clear vulnerability or bug that can cause severe production/security impact",
    "- high: likely bug, security issue, data loss, auth issue, or major reliability problem",
    "- medium: realistic issue with moderate impact",
    "- low: minor but actionable issue, usually not worth inline comment unless configured",
    "- Do not mark a finding high or critical unless there is clear realistic impact.",
    "- Most maintainability issues should be medium or low.",
    "- Critical should be rare.",
    "",
    "Category guidance:",
    "- bug: logic error, edge case, error handling issue, race condition, incorrect behavior",
    "- security: auth/authz issue, injection, secret exposure, unsafe input handling, sensitive logging",
    "- test: missing or weak tests for changed behavior",
    "- quality: maintainability issue that increases realistic defect risk",
    "- performance: inefficient behavior with realistic performance impact",
    "- docs: missing docs for changed public behavior or configuration",
    "",
    "Return only valid JSON in this exact shape:",
    "{",
    '"summary": {',
    '"risk_level": "low|medium|high|critical",',
    '"text": "Concise summary of what changed.",',
    '"changed_areas": ["area 1", "area 2"],',
    '"review_focus": ["specific thing reviewers should check"],',
    '"test_observations": ["specific test coverage observation"]',
    "},",
    '"findings": [',
    "{",
    '"file": "path/to/file.ext",',
    '"line": 123,',
    '"severity": "low|medium|high|critical",',
    '"category": "bug|security|test|quality|performance|docs",',
    '"title": "Short finding title",',
    '"message": "Specific explanation of the issue.",',
    '"suggestion": "Specific suggested fix or mitigation.",',
    '"confidence": 0.85',
    "}",
    "]",
    "}"
  );

  return lines.join("\n");
}

export function buildCombinedReviewPrompt(input: PromptBuildInput): BuiltPrompt {
  return {
    system: buildBaseSystemPrompt(),
    user: buildCombinedUserPrompt(input)
  };
}

export { PROMPT_VERSION };
