import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA_ROOT = process.platform === "win32"
  ? process.env.LOCALAPPDATA ?? os.homedir()
  : process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share");

export function defaultDataPath(name: string): string {
  const current = path.join(DATA_ROOT, "forummcp", name);
  const legacy = path.join(DATA_ROOT, "mcp-unknowncheat", name);
  // Keep existing profiles and indexes usable without moving account data.
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}
