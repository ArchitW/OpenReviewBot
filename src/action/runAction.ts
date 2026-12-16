import * as core from "@actions/core";
import type { Environment } from "../git/github/event.js";
import type { GitProvider } from "../git/GitProvider.js";
import type { LLMClient } from "../llm/LLMClient.js";
import {
  runOpenReviewBot,
  type PipelineDependencies,
  type PipelineLogger
} from "../pipeline/runReview.js";
import { buildActionSetup, type ActionRawInputs } from "./inputs.js";

export interface ActionCore {
  getInput(name: string): string;
  setFailed(message: string): void;
  warning(message: string): void;
  info(message: string): void;
  debug(message: string): void;
}

export interface RunActionDependencies {
  core?: ActionCore;
  env?: Environment;
  git?: GitProvider;
  llm?: LLMClient;
  writeReport?: PipelineDependencies["writeReport"];
}

function actionLogger(actions: ActionCore): PipelineLogger {
  return {
    debug: (message) => {
      actions.debug(message);
    },
    info: (message) => {
      actions.info(message);
    },
    warn: (message) => {
      actions.warning(message);
    },
    error: (message) => {
      actions.warning(message);
    }
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Read action inputs, run the review pipeline, and report status to Actions. */
export async function runAction(deps: RunActionDependencies = {}): Promise<number> {
  const actions = deps.core ?? core;
  const env = deps.env ?? process.env;

  try {
    const raw: ActionRawInputs = {
      config: actions.getInput("config"),
      dryRun: actions.getInput("dry-run"),
      failOn: actions.getInput("fail-on"),
      maxComments: actions.getInput("max-comments"),
      reportPath: actions.getInput("report-path"),
      env
    };
    const setup = buildActionSetup(raw);

    const code = await runOpenReviewBot(setup.runtime, {
      env,
      logger: actionLogger(actions),
      configOverrides: setup.overrides,
      ...(deps.git === undefined ? {} : { git: deps.git }),
      ...(deps.llm === undefined ? {} : { llm: deps.llm }),
      ...(deps.writeReport === undefined ? {} : { writeReport: deps.writeReport })
    });

    if (code === 2) {
      actions.setFailed("OpenReviewBot found blocking issues.");
    } else if (code === 1) {
      actions.setFailed("OpenReviewBot review failed.");
    }

    return code;
  } catch (error) {
    actions.setFailed(`OpenReviewBot failed: ${errorMessage(error)}`);
    return 1;
  }
}
