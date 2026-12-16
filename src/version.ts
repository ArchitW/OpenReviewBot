import { readFileSync } from "node:fs";

/** The OpenReviewBot application version. Keep in sync with package.json. */
export const TOOL_VERSION = "0.1.0";

/** Read the version from package.json and fall back to TOOL_VERSION. */
export function readPackageVersion(): string {
  try {
    const packageUrl = new URL("../../package.json", import.meta.url);
    const parsed: unknown = JSON.parse(readFileSync(packageUrl, "utf-8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      typeof parsed.version === "string" &&
      parsed.version.length > 0
    ) {
      return parsed.version;
    }
  } catch {
    // Fall back when package.json is not available next to the bundle.
  }
  return TOOL_VERSION;
}
