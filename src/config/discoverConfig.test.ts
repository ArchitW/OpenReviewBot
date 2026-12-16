import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverConfigPath } from "./discoverConfig.js";

const directories: string[] = [];

function tempRepo(): string {
  const directory = mkdtempSync(join(tmpdir(), "orb-discover-"));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("discoverConfigPath", () => {
  it("finds the config in the starting directory", () => {
    const root = tempRepo();
    mkdirSync(join(root, ".git"));
    const config = join(root, ".openreviewbot.yml");
    writeFileSync(config, "enabled: true\n", "utf-8");

    expect(discoverConfigPath(root)).toBe(config);
  });

  it("finds the config in a parent directory up to the git root", () => {
    const root = tempRepo();
    const nested = join(root, "packages", "app");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(nested, { recursive: true });
    const config = join(root, ".openreviewbot.yml");
    writeFileSync(config, "enabled: true\n", "utf-8");

    expect(discoverConfigPath(nested)).toBe(config);
  });

  it("prefers the nearest config file", () => {
    const root = tempRepo();
    const nested = join(root, "packages", "app");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(root, ".openreviewbot.yml"), "enabled: true\n", "utf-8");
    const nearest = join(nested, ".openreviewbot.yml");
    writeFileSync(nearest, "enabled: false\n", "utf-8");

    expect(discoverConfigPath(nested)).toBe(nearest);
  });

  it("does not search above the git root", () => {
    const parent = tempRepo();
    const root = join(parent, "repo");
    const nested = join(root, "src");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(parent, ".openreviewbot.yml"), "enabled: true\n", "utf-8");

    expect(discoverConfigPath(nested)).toBe(join(nested, ".openreviewbot.yml"));
  });

  it("returns the default path in the starting directory when no config exists", () => {
    const root = tempRepo();
    const nested = join(root, "a", "b");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(nested, { recursive: true });

    expect(discoverConfigPath(nested)).toBe(join(nested, ".openreviewbot.yml"));
  });
});
