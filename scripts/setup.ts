import { once } from "node:events";
import { createInterface } from "node:readline/promises";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { hashPassword, newSessionSecret } from "../src/server/infra/auth.js";
import {
  defaultLocalHostname,
  getDataDir,
  guessClaudeConfigDir,
  resolveClaudeCommand,
  localIpAddresses,
  preferredLanHost,
  type StoredAuth,
  type StoredConfig,
} from "../src/server/infra/config.js";

const dataDir = getDataDir();
const configPath = join(dataDir, "config.json");
const authPath = join(dataDir, "auth.json");

await mkdir(join(dataDir, "uploads"), { recursive: true, mode: 0o700 });
await mkdir(join(dataDir, "logs"), { recursive: true, mode: 0o700 });
await chmod(dataDir, 0o700);

const localHostname = defaultLocalHostname();
const first = process.env.CLAUDE_REMOTER_PASSWORD || await readSecret("Set the access password (at least 10 characters): ");
const second = process.env.CLAUDE_REMOTER_PASSWORD || await readSecret("Repeat the access password: ");
if (first !== second) throw new Error("Passwords do not match");
const password = await hashPassword(first);
const auth: StoredAuth = { ...password, sessionSecret: newSessionSecret() };
await writePrivateJson(authPath, auth);

let previous: Partial<StoredConfig> = {};
try {
  previous = JSON.parse(await readFile(configPath, "utf8")) as Partial<StoredConfig>;
} catch {
  // First setup.
}

const defaultPort = Number(process.env.CLAUDE_REMOTER_PORT || previous.port || 8443);
const port = await readPort(defaultPort);
const backend = process.argv.includes("--dsh") ? "dsh" : process.env.CLAUDE_REMOTER_BACKEND ?? previous.backend ?? "claude";
if (backend !== "claude" && backend !== "dsh") throw new Error("Choose claude or dsh");
const claudePath = backend === "dsh" ? previous.claudePath ?? "" : await readClaudeCommand();
const claudeConfigDir = backend === "dsh" ? previous.claudeConfigDir : await readClaudeConfigDir(claudePath);

const config: StoredConfig = {
  backend, harnessHome: process.env.CHATOCV_HOME ?? previous.harnessHome,
  host: backend === "dsh" ? "127.0.0.1" : process.env.CLAUDE_REMOTER_HOST || previous.host || "0.0.0.0",
  port,
  claudePath,
  claudeConfigDir,
  projectRoot: resolve(process.env.CLAUDE_REMOTER_PROJECT_ROOT || previous.projectRoot || homedir()),
  localHostname,
  maxActiveSessions: previous.maxActiveSessions || 3,
};
await writePrivateJson(configPath, config);

const displayHost = backend === "dsh" ? "127.0.0.1" : preferredLanHost(localHostname, localIpAddresses());
if (backend === "claude") process.stdout.write(`\nClaude command: ${claudePath}\nClaude config dir: ${claudeConfigDir}\n`);
process.stdout.write(`\nSetup complete.\nOpen: http://${displayHost}:${config.port}\n`);
process.stdout.write("Run npm start, then open that address from a browser on your LAN.\n");

// Pick the Claude command: CLAUDE_COMMAND / CLAUDE_PATH, else ask (default: `claude`).
async function readClaudeCommand(): Promise<string> {
  const fromEnv = process.env.CLAUDE_COMMAND || process.env.CLAUDE_PATH;
  if (fromEnv) return resolveClaudeCommand(fromEnv);
  const fallback = "claude";
  const answer = await ask(`Claude command, a name on PATH or a path (press Enter for ${fallback}): `);
  return resolveClaudeCommand(answer || fallback);
}

// Pick the config directory the command uses (settings.json, projects/).
async function readClaudeConfigDir(command: string): Promise<string> {
  const fromEnv = process.env.CLAUDE_REMOTER_CLAUDE_CONFIG_DIR;
  if (fromEnv) return resolve(fromEnv);
  const fallback = command === previous.claudePath && previous.claudeConfigDir
    ? previous.claudeConfigDir
    : guessClaudeConfigDir(command);
  const answer = await ask(`Claude config directory used by that command (press Enter for ${fallback}): `);
  return resolve(answer ? answer.replace(/^~(?=$|\/)/, homedir()) : fallback);
}

// Ask one question on an interactive terminal; returns "" when non-interactive or on EOF.
async function ask(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await Promise.race([rl.question(prompt), once(rl, "close").then(() => "")])).trim();
  } finally {
    rl.close();
  }
}

async function writePrivateJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function readPort(defaultPort: number): Promise<number> {
  if (process.env.CLAUDE_REMOTER_PORT) return defaultPort;
  const answer = await ask(`Listen port (press Enter for ${defaultPort}): `);
  if (!answer) return defaultPort;
  const port = Number(answer);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port must be an integer between 1 and 65535");
  return port;
}

async function readSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("Set CLAUDE_REMOTER_PASSWORD in non-interactive environments");
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  return await new Promise<string>((resolveSecret, reject) => {
    let value = "";
    const onData = (chunk: string) => {
      if (chunk === "") {
        cleanup();
        reject(new Error("Cancelled"));
        return;
      }
      if (chunk === "\r" || chunk === "\n") {
        cleanup();
        process.stdout.write("\n");
        resolveSecret(value);
        return;
      }
      if (chunk === "") value = value.slice(0, -1);
      else if (chunk >= " ") value += chunk;
    };
    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    process.stdin.on("data", onData);
  });
}
