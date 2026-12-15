import { chromium } from "@playwright/test";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Prefer Playwright's own browser. Shared macOS builds may already have a headless shell.
export function browserOptions() {
  if (process.env.REMOTER_CHROMIUM) return { executablePath: process.env.REMOTER_CHROMIUM };
  if (process.platform !== "darwin" || existsSync(chromium.executablePath())) return {};
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return {};
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  for (const dir of readdirSync(cache).filter(n => /^chromium_headless_shell-\d+$/.test(n)).sort().reverse()) {
    const executablePath = join(cache, dir, "chrome-headless-shell-mac-" + arch, "chrome-headless-shell");
    if (existsSync(executablePath)) return { executablePath };
  }
  return {};
}
