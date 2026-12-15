import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadRuntimeConfig,
  guessClaudeConfigDir,
  isPathInside,
  preferredLanHost,
  redactSecrets,
  resolveClaudeCommand,
  resolveClaudeConfigDir,
} from "../../src/server/infra/config.js";

describe("configuration security", () => {
  it("prefers a private LAN address for phones", () => {
    expect(preferredLanHost("mac.local", ["100.64.0.2", "192.168.50.207"])).toBe("192.168.50.207");
    expect(preferredLanHost("mac.local", [])).toBe("mac.local");
  });

  it("rejects sibling and traversal paths", () => {
    expect(isPathInside("/Users/test", "/Users/test/project")).toBe(true);
    expect(isPathInside("/Users/test", "/Users/test-other/project")).toBe(false);
    expect(isPathInside("/Users/test", "/Users/test/project/../../secret")).toBe(false);
  });

  it("redacts credential-like values", () => {
    expect(redactSecrets("ANTHROPIC_AUTH_TOKEN=token-super-secret-value")).not.toContain("super-secret");
    expect(redactSecrets("https://alice:password@example.com/path")).not.toContain("password");
    expect(redactSecrets("auth sk-ant-api03-abcdefgh1234")).not.toContain("abcdefgh");
    expect(redactSecrets("api_key_0123456789abcdef")).not.toContain("0123456789");
    expect(redactSecrets("<task-notification> and monkey_business_x")).toBe("<task-notification> and monkey_business_x");
    expect(redactSecrets("gateway https://private.example/v1", ["https://private.example/v1"]))
      .toBe("gateway [REDACTED]");
  });

  it("detects a symlink that escapes the root after canonicalization", async () => {
    const base = await mkdtemp(join(tmpdir(), "remoter-path-"));
    const root = join(base, "root");
    const outside = join(base, "outside");
    await Promise.all([mkdir(root), mkdir(outside)]);
    await symlink(outside, join(root, "escape"));
    expect(isPathInside(await realpath(root), await realpath(join(root, "escape")))).toBe(false);
  });
});

describe("custom Claude command", () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const key of ["HOME", "PATH", "CLAUDE_CONFIG_DIR", "CLAUDE_REMOTER_CLAUDE_CONFIG_DIR"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("resolves a wrapper command by name on PATH or by path", async () => {
    const bin = await realpath(await mkdtemp(join(tmpdir(), "remoter-bin-")));
    const wrapper = join(bin, "claude-work");
    await writeFile(wrapper, "#!/bin/sh\nexec claude \"$@\"\n");
    await chmod(wrapper, 0o755);
    process.env.PATH = `${bin}:${saved.PATH}`;
    expect(resolveClaudeCommand("claude-work")).toBe(wrapper);
    expect(resolveClaudeCommand(wrapper)).toBe(wrapper);
    expect(() => resolveClaudeCommand("claude-definitely-missing")).toThrow(/Could not find/);
  });

  it("guesses ~/.claude-<name> for claude-<name> wrappers", async () => {
    const home = await mkdtemp(join(tmpdir(), "remoter-home-"));
    await mkdir(join(home, ".claude-work"));
    process.env.HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR;
    expect(guessClaudeConfigDir("/usr/local/bin/claude-work")).toBe(join(home, ".claude-work"));
    expect(guessClaudeConfigDir("/usr/local/bin/claude-other")).toBe(join(home, ".claude"));
    expect(guessClaudeConfigDir("/usr/local/bin/claude")).toBe(join(home, ".claude"));
  });

  it("prefers the runtime override, then config.json, then CLAUDE_CONFIG_DIR", () => {
    process.env.HOME = "/home/test";
    delete process.env.CLAUDE_REMOTER_CLAUDE_CONFIG_DIR;
    delete process.env.CLAUDE_CONFIG_DIR;
    expect(resolveClaudeConfigDir()).toBe("/home/test/.claude");
    process.env.CLAUDE_CONFIG_DIR = "/env/dir";
    expect(resolveClaudeConfigDir()).toBe("/env/dir");
    expect(resolveClaudeConfigDir("/stored/dir")).toBe("/stored/dir");
    process.env.CLAUDE_REMOTER_CLAUDE_CONFIG_DIR = "/override/dir";
    expect(resolveClaudeConfigDir("/stored/dir")).toBe("/override/dir");
  });
});

describe("DSH backend", () => {
  it("uses loopback and an independent port without loading Claude files or a project", async () => {
    const dir = await mkdtemp(join(tmpdir(), "remoter-dsh-"));
    try {
      vi.stubEnv("CLAUDE_REMOTER_DATA_DIR", dir);
      vi.stubEnv("CLAUDE_REMOTER_BACKEND", "dsh");
      vi.stubEnv("CLAUDE_REMOTER_PORT", "8444");
      await writeFile(join(dir, "config.json"), JSON.stringify({
        host: "0.0.0.0", port: 8443, projectRoot: join(dir, "missing"),
      }));
      await writeFile(join(dir, "auth.json"), JSON.stringify({
        sessionSecret: "fixture", passwordSalt: "fixture", passwordHash: "fixture",
      }));
      expect(await loadRuntimeConfig()).toMatchObject({
        host: "127.0.0.1", port: 8444, backend: "dsh", databasePath: "", claudeConfigDir: "",
      });
      vi.stubEnv("CLAUDE_REMOTER_PORT", "70000");
      await expect(loadRuntimeConfig()).rejects.toThrow("Invalid port");
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, {recursive:true, force:true});
    }
  });
});
