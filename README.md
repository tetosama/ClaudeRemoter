# Claude Remoter

Claude Remoter is a web console for Claude Code that runs entirely on your own machine. It reuses the current system user's Claude CLI, `~/.claude/settings.json`, the third-party `ANTHROPIC_BASE_URL`, and the native session history, so phones or browsers on the same LAN can pick up work securely.

## DSH on this machine

On macOS or Linux, use an existing signed-in ChatOCV Harness Host with the native DSH connector. Claude Code remains the default backend. An existing Remoter installation can use its current password and start a separate DSH process without rewriting its settings.

```sh
npm run install:dsh
# Restart the Harness Host after installing the device module.
CHATOCV_HOME="$HOME/.chatocv-harness" CLAUDE_REMOTER_PORT=8444 npm run start:dsh
```

Open [the local DSH page](http://127.0.0.1:8444), sign in, and match the fingerprint under **Harness → Settings → Remote control** before approving the request. Access is scoped to this login for up to eight hours. Disconnect it there at any time. Restarting the Host clears direct grants. The Host owns the history and runs the tools. Local connections work while cross-device access is disabled. Start the Host with `CHATOCV_DSH_LOCAL_ONLY=1` to prevent network registration even if the switch is on. Set `CHATOCV_HOME` to the same directory on both sides.

For a new DSH-only installation, run `npm run setup:dsh` first. Setup writes configuration and replaces the password, so use a separate `CLAUDE_REMOTER_DATA_DIR` for both commands if you want a second installation. DSH mode requires neither a Claude executable nor a Claude account. The DSH server listens on loopback only. Use the ChatOCV WebUI with the same verified account from other devices.

The DSH toolbar follows the Host model catalog, reasoning options and permission presets. A verified ChatOCV browser with prompt and tool-decision rights can select Auto from the session toolbar. Auto lets the model review tool calls that may run outside the sandbox. Other preset changes and local DSH connections require confirmation in Harness. The toolbar shows available session totals, decode speed, cache hits and context occupancy reported by the Host. Files are limited to 8 MiB each, with up to eight staged per client and 32 MiB total per Host. Unsent transfers expire after five minutes of inactivity. Retrying a matching file resumes from its acknowledged offset. Images require model support. Sent attachments appear by name in shared history. The Host also handles question replies, task cancellation, approval and branching.

The API 2 device module is trusted code loaded inside Harness. Install only a reviewed checkout. The installer writes to a private directory under `~/.local/share/claude-remoter/dsh`. If overriding `CLAUDE_REMOTER_DEVICE_DIR`, use the same directory for install and Host startup. Install again and restart the Host after device changes. Rebuild and publish the embedded view with `npm run build:embed && npm run publish:embed`. Restart the standalone app after updating it. API 1 adapters cannot be used.

For cross-device use, sign in to ChatOCV from Harness and review the permissions. Use a TOTP authenticator to verify the browser. Remote control is off for each new Harness login. Turn on **Settings → ChatOCV → Remote control** in Harness to connect verified browsers on the same account. Turning it off disconnects the browsers and leaves the local app running. Each browser profile requires verification every seven days. Sign in to Harness again when the login expires. This grants access to tool calls, redacted commands and results, which may still contain sensitive data. Old browser grants are not imported. Both views show Thinking activity while a response streams. After a step completes, verified viewers can expand the Thinking text displayed by Harness for any model or provider. This includes saved history. The reader applies the same redaction rules as for replies and omits signatures, raw stream data and environment objects. Where display text is unavailable, the row shows only status or elapsed time.

## Claude Code features

- Browse, create, and continue Claude Code sessions by project directory
- Live Markdown, thinking, tool calls, and results
- Answer `AskUserQuestion` single-select, multi-select, and custom answers
- Handle tool permissions and switch between Default, Accept edits, Plan, Auto, Don't ask, and Full access mid-run
- Fork from any historical message; the original session stays untouched
- Pick configured models from `settings.json` and set the Effort level per session
- Upload images and files without touching the Git working tree
- Single-password sign-in, Origin/CSRF checks, and login rate limiting
- Three-pane desktop layout and drawer layout on phones

## Requirements

- macOS, or a mainstream glibc-based Linux distribution (Debian, Ubuntu, Fedora, and similar)
- Node.js 22 or newer
- A working `claude` command
- Base URL, credentials, and at least one model already configured in `~/.claude/settings.json`

Notes for Linux:

- A `claude` installed via the official install script usually lives in `~/.local/bin`; if it cannot be found at runtime, enter its absolute path at the setup prompt (or set `CLAUDE_COMMAND`), or edit `claudePath` in `config.json` later.
- Alpine (musl) ships no prebuilt better-sqlite3 binary, so `npm install` needs `python3`, `make`, and `g++` on the machine to compile it.
- Linux does not resolve `<hostname>.local` by default (mDNS/Avahi needs extra configuration); access the server by its LAN IP instead.

Claude Remoter does not copy or display the Base URL or API token. The Agent SDK invokes the current `claude` executable directly, so the web UI and the terminal share the same configuration and session files.

## Install and first-time setup

```bash
npm install
npm run setup
```

`setup` asks in the terminal for an access password of at least 10 characters and generates the following under `~/.claude-remoter/`:

- `auth.json`: the scrypt password hash and a random cookie secret
- `config.json`: the listen address, Claude path, and project root

It also asks which Claude command to run and which config directory that command uses (see [Custom Claude command](#custom-claude-command)); press Enter to keep the plain `claude` and `~/.claude`.

All secret files are readable only by the current system user. Do not share `auth.json` or `settings.json`.

## Running

Development mode:

```bash
npm run dev
```

Production build and manual start:

```bash
npm run build
npm start
```

The default address is `http://<Mac name>.local:8443`; on Linux use the LAN IP instead, for example `http://192.168.1.10:8443`. The service runs only after you start it manually; no background daemon (LaunchAgent/systemd) is installed.

## Usage

1. After signing in, the app discovers existing projects and sessions from `~/.claude/projects` (or the `projects/` of the configured `claudeConfigDir`).
2. The "＋" button opens the server-side directory picker; its scope defaults to the current user's home.
3. After creating a session, you can pick the model, permission mode, and Effort level before sending the first message.
4. Pending permission or question prompts appear as inline cards; after a brief disconnect the browser reconnects and replays events cached by the current process.
5. A service restart marks running turns as "Interrupted", but already persisted Claude sessions can continue.

Do not send messages to the same Claude session from the terminal and the web at the same time. The app reports external transcript updates but cannot prevent another terminal process from writing concurrently.

The sidebar counts follow the resumable top-level sessions returned by the Agent SDK's `listSessions()`. Internal transcripts under `subagents/`, empty JSONL files that contain only an init record, and similar files are not resumable user sessions, so they are not presented as continuable conversations.

### Full access

Full access maps to Claude Code's `bypassPermissions`. It lets Claude run commands and modify files the current system user can access, without per-action confirmation. The UI asks for confirmation before each switch, but it is not a container sandbox.

## Data locations

Application metadata lives in `~/.claude-remoter/remoter.sqlite3`. SQLite only records the project index, Web/SDK session mappings, modes, models, Effort levels, fork relationships, and attachment metadata.

Attachments live in `~/.claude-remoter/uploads/<session-id>/`:

- 25 MiB maximum per file
- 100 MiB maximum total per turn
- PNG, JPEG, GIF, and WebP are sent as image blocks
- Other files are handed to Claude for reading through controlled local paths

The raw conversation still uses Claude Code's JSONL transcript as the source of truth.

## Configuration

`~/.claude-remoter/config.json` supports these fields:

- `host`: defaults to `0.0.0.0`
- `port`: defaults to `8443`
- `claudePath`: absolute path to the Claude command to run (the official `claude` or a wrapper such as `claude-work`)
- `claudeConfigDir`: the config directory that command uses (its `settings.json` and `projects/`); defaults to `$CLAUDE_CONFIG_DIR` or `~/.claude`
- `projectRoot`: the root the web directory browser may browse
- `maxActiveSessions`: defaults to `3`

### Custom Claude command

You can run a wrapper script or alternative build instead of the plain `claude`, for example a `claude-work` that sets its own `CLAUDE_CONFIG_DIR=~/.claude-work`. Enter the command name (looked up on `PATH`) or a path when setup asks, or set it non-interactively:

```bash
CLAUDE_COMMAND=claude-work npm run setup
```

Setup then proposes the matching config directory: for a command named `claude-<name>` it uses `~/.claude-<name>` when that directory exists, otherwise `$CLAUDE_CONFIG_DIR` or `~/.claude`. Set `CLAUDE_REMOTER_CLAUDE_CONFIG_DIR` to choose it explicitly. The web UI reads models from that directory's `settings.json` and sessions from its `projects/`, and the server exports it as `CLAUDE_CONFIG_DIR` to the Claude processes it starts, so it must match the directory the command really uses.

The command must be executable by the user who runs the server and must forward its arguments to Claude Code (for example `exec claude "$@"`).

The web model list reads and deduplicates only these fields; it does not call the third-party gateway's model enumeration endpoint:

- `model`
- `ANTHROPIC_MODEL`
- `ANTHROPIC_DEFAULT_HAIKU_MODEL`
- `ANTHROPIC_DEFAULT_OPUS_MODEL`
- `ANTHROPIC_DEFAULT_SONNET_MODEL`
- `CLAUDE_CODE_SUBAGENT_MODEL`

## Verification

```bash
npm run typecheck
npm test
npm run build
```

Playwright starts an isolated instance at `https://127.0.0.1:9443` without touching real models:

```bash
npx playwright install chromium
npm run test:e2e
```

The optional real smoke test makes a few model calls through the current third-party gateway and verifies create, resume, and fork:

```bash
CLAUDE_REMOTER_REAL_SMOKE=1 npm run smoke:real
```

Tests use temporary projects and clean up the sessions they create; the real smoke test does not run by default.

## Security boundaries

- This is a single-user LAN tool and should not be exposed directly to the public internet.
- The sign-in password and Claude API credentials stay on this Mac.
- The sign-in cookie is HttpOnly and SameSite=Strict; both write requests and the WebSocket verify the Origin.
- Logs strip cookies, Authorization, and common credential fields.
- The app runs as the current system user; Full access has that user's own file permissions.

## Standalone and embedded chat

The standalone entry selects Claude Code or DSH on startup. The embedded entry uses a host-supplied [v2 adapter](src/web/embed/contract.ts). Both share the [conversation view](src/web/widgets/chat/view/Conversation.tsx) and [composer toolbar](src/web/widgets/chat/view/ComposerTools.tsx). In ChatOCV the parent WebUI owns the paired channel, routing and credentials. Harness owns DSH history. The panel never connects to a local port.

Run these commands in this checkout with the repository dependencies and Playwright Chromium installed.

- `npm run build:embed` writes the self-contained ES module, CSS and SHA-256 manifest to `dist/embed`.
- `npm run test:embed` checks the built artifacts and mounts them with a mock adapter in a headless mobile browser. Set `REMOTER_CHROMIUM` to select an installed browser.
- `npm run publish:embed` verifies the candidate before replacing `current.json`. The default destination is `~/.local/share/claude-remoter/embed`. Set `REMOTER_RELEASE_DIR` to choose another absolute directory. Point the WebUI setting `remoterDir` at that same directory, read-only from the server.
- `npm run update:embed` requires a clean checkout. It pulls with `--ff-only`, installs locked dependencies, typechecks, tests, builds and publishes. Local development can use the build and publish commands without pulling.
- `npm run rollback:embed -- BUILD_ID` validates and selects a previous release. Refresh the Remote tab after switching. Keep previous version directories available for existing tabs.

Load the CSS and ES module inside a host-managed shadow root. Call `mountRemoter(element, { adapter, locale, theme, onError })`, then `update({locale, theme})` for display changes and `dispose()` before switching sessions. Use immutable snapshots and notify subscribers on each change. Enforce permissions at the execution host. The module runs in the WebUI origin and must be trusted with decrypted messages.
