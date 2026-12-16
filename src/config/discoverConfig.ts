import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const DEFAULT_CONFIG_FILE = ".openreviewbot.yml";

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Find the config file from a starting directory upward to the git root.
 *
 * The search checks the starting directory first, then each parent directory.
 * It stops after checking the directory that contains `.git`. When no config
 * file exists, it returns the default path in the starting directory so callers
 * can still pass it to the optional config loader.
 */
export function discoverConfigPath(startDir: string = process.cwd()): string {
  const start = resolve(startDir);
  let directory = start;

  while (true) {
    const candidate = join(directory, DEFAULT_CONFIG_FILE);
    if (isFile(candidate)) {
      return candidate;
    }

    if (existsSync(join(directory, ".git"))) {
      return join(start, DEFAULT_CONFIG_FILE);
    }

    const parent = dirname(directory);
    if (parent === directory) {
      return join(start, DEFAULT_CONFIG_FILE);
    }
    directory = parent;
  }
}
