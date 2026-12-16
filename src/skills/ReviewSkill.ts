import type { LLMClient } from "../llm/LLMClient.js";
import type { SkillInput, SkillName, SkillResult } from "../schemas/skills.js";

/** A review skill that can be executed by the pipeline. */
export interface ReviewSkill {
  readonly name: SkillName;
  readonly enabled: boolean;
  run(input: SkillInput, llm: LLMClient): Promise<SkillResult>;
}
