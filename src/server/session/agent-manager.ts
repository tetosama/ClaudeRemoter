// Runs Claude agent turns for sessions, buffering and broadcasting events to websocket clients.
// Each session keeps one Claude process across turns while it has background tasks running, so
// those tasks can be listed and stopped; once it is idle with none, its input closes and it exits.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { WebSocket } from "ws";
import { query, renameSession } from "@anthropic-ai/claude-agent-sdk";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  ClientCommand,
  EffortLevel,
  PermissionMode,
  QuestionDto,
  ServerEvent,
  ServerEventType,
  SessionDto,
  TasksChangedDto,
} from "../../shared/protocol.js";
import type { RuntimeConfig } from "../infra/config.js";
import { redactSecrets } from "../infra/config.js";
import type { AppDatabase, SessionRecord, UploadRecord } from "../data/db.js";
import { DRAFT_TITLE, sessionDto } from "../data/db.js";
import { IMAGE_MIMES, MAX_TURN_UPLOAD_BYTES } from "../data/uploads.js";
import { BackgroundTasks } from "./background-tasks.js";
import { normalizeTranscriptMessage, sdkSessionId, streamDeltaFromSdkMessage } from "./messages.js";

const MAX_BUFFER_EVENTS = 2_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
// How long a stopped turn may take to report that it ended before its process is ended instead.
const STOP_GRACE_MS = 8_000;

interface PendingInteraction {
  id: string;
  kind: "question" | "permission";
  input: Record<string, unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

// The turn in progress: who waits for it, and the title to write back once it ends.
interface Turn {
  done: () => void;
  keptTitle: string | null;
}

interface LiveSession {
  seq: number;
  events: ServerEvent[];
  eventBytes: number;
  sockets: Set<WebSocket>;
  // The session's Claude process, its open input and the loop reading its output.
  query: any | null;
  input: InputQueue | null;
  pump: Promise<void> | null;
  running: boolean;
  turn: Turn | null;
  pending: Map<string, PendingInteraction>;
  interrupted: boolean;
  // Ends the process if a stopped turn never reports that it ended.
  stopTimer: ReturnType<typeof setTimeout> | null;
  internalWriteUntil: number;
  tasks: BackgroundTasks;
  // A notice came in for a task this process is not running (one left unfinished when the
  // session was resumed) and the model has not answered since. The CLI closes such a notice
  // with a result of its own; that result must not end the user's turn, which is still to come.
  noticeOnly: boolean;
}

type TurnOutcome = "completed" | "interrupted" | "failed";

export class AgentManager {
  private readonly sessions = new Map<string, LiveSession>();
  private runningCount = 0;

  // Create the manager around the runtime configuration and shared database.
  constructor(
    private readonly config: RuntimeConfig,
    private readonly db: AppDatabase,
    private readonly stopGraceMs = STOP_GRACE_MS,
  ) {}

  // Attach a websocket to a session and replay any buffered events it missed.
  connect(sessionId: string, socket: WebSocket, lastSeq = 0): () => void {
    this.requireSession(sessionId);
    const live = this.live(sessionId);
    live.sockets.add(socket);
    for (const event of live.events) if (event.seq > lastSeq) safeSend(socket, event);
    safeSend(socket, this.ephemeralMetadata(sessionId, live));
    safeSend(socket, this.ephemeral(sessionId, live, "tasks.changed", { tasks: live.tasks.list() } satisfies TasksChangedDto));
    return () => live.sockets.delete(socket);
  }

  // Dispatch a client command to the matching session operation.
  async command(sessionId: string, command: ClientCommand): Promise<void> {
    switch (command.type) {
      case "hello":
        return;
      case "send":
        await this.send(sessionId, command.text, command.uploadIds || []);
        return;
      case "answer":
        this.answer(sessionId, command.interactionId, command.answers);
        return;
      case "permission":
        this.decidePermission(sessionId, command.interactionId, command.decision, command.message);
        return;
      case "set_mode":
        await this.setMode(sessionId, command.mode);
        return;
      case "set_model":
        await this.setModel(sessionId, command.model);
        return;
      case "set_effort":
        await this.setEffort(sessionId, command.effort);
        return;
      case "interrupt":
        await this.interrupt(sessionId);
        return;
      case "stop_task":
        await this.stopTask(sessionId, command.taskId);
        return;
    }
  }

  // Tell connected clients when the Claude CLI changes a transcript outside the app.
  notifyExternalChange(changedPath: string): void {
    if (!changedPath.endsWith(".jsonl")) return;
    const changedSdkId = basename(changedPath, ".jsonl");
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(changedSdkId)) return;
    const now = Date.now();
    let matched = false;
    for (const [sessionId, live] of this.sessions) {
      const row = this.db.getSession(sessionId);
      if (!row?.sdk_session_id || row.sdk_session_id !== changedSdkId) continue;
      matched = true;
      if (now <= live.internalWriteUntil) continue;
      this.emit(sessionId, "external.changed", { scope: "session", message: "The Claude CLI updated this session's history." });
    }
    if (!matched) {
      for (const sessionId of this.sessions.keys()) {
        this.emit(sessionId, "external.changed", { scope: "list", message: "The Claude CLI added new history." });
      }
    }
  }

  // Whether a turn is running in the session (it cannot be deleted meanwhile).
  isRunning(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.running ?? false;
  }

  // Add what only the live process knows (its running background tasks) to a stored session.
  decorate(session: SessionDto): SessionDto {
    return { ...session, backgroundTasks: this.sessions.get(session.id)?.tasks.liveCount() ?? 0 };
  }

  // Note that the app itself is about to write the session's transcript (a rename), so the
  // file watcher does not report it to clients as a change made by the Claude CLI.
  noteInternalWrite(sessionId: string): void {
    this.live(sessionId).internalWriteUntil = Date.now() + 3_000;
  }

  // Drop the in-memory state of a deleted session, end its Claude process and close its sockets.
  forget(sessionId: string): void {
    const live = this.sessions.get(sessionId);
    if (!live) return;
    closeProcess(live);
    for (const socket of live.sockets) socket.close();
    this.sessions.delete(sessionId);
  }

  // Interrupt every running turn and end every Claude process, used when the server shuts down.
  async shutdown(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.interrupt(id)));
    for (const live of this.sessions.values()) closeProcess(live);
  }

  // Run one agent turn: hand the message to the session's Claude process (starting one if
  // needed) and wait until that turn's result arrives.
  private async send(sessionId: string, text: string, uploadIds: string[]): Promise<void> {
    let row = this.requireSession(sessionId);
    if (!(await isDirectory(row.project_id))) throw new Error("The project directory is currently unavailable");
    const live = this.live(sessionId);
    if (live.running) throw new Error("This session is already running. Wait for it or stop the current turn first");
    if (this.runningCount >= this.config.maxActiveSessions) throw new Error("Active session limit reached. Try again shortly");
    const uploads = this.db.getUploads(uploadIds, sessionId);
    if (uploads.length !== new Set(uploadIds).size) throw new Error("Some attachments do not exist or do not belong to this session");
    const totalBytes = uploads.reduce((sum, upload) => sum + upload.size, 0);
    if (totalBytes > MAX_TURN_UPLOAD_BYTES) throw new Error("Attachments for this turn exceed 100 MiB in total");
    if (!text.trim() && uploads.length === 0) throw new Error("Message cannot be empty");
    // A process whose input already closed is on its way out (it may still be answering a
    // finished background task); let it finish before a new one resumes the session.
    if (live.input?.ended && live.pump) await live.pump;
    if (live.running) throw new Error("This session is already running. Wait for it or stop the current turn first");

    // A draft the user already renamed keeps that name; it is written to the transcript after
    // this first turn, otherwise the next history import would replace it with the first prompt.
    row = this.requireSession(sessionId);
    const keptTitle = row.state === "draft" && row.title !== DRAFT_TITLE ? row.title : null;
    this.db.updateSession(sessionId, {
      title: row.state === "draft" && text.trim() && !keptTitle ? summarizeTitle(text) : row.title,
    });
    const done = this.beginTurn(sessionId, live, { text, uploadIds }, keptTitle);
    try {
      const message = await buildUserMessage(text, uploads);
      if (live.interrupted) throw new Error("User interrupted the turn");
      if (!live.input) await this.startProcess(sessionId, live);
      live.input!.push(message);
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : String(error), this.config.sensitiveValues);
      this.finishTurn(sessionId, live, live.interrupted ? "interrupted" : "failed", { message });
    }
    await done;
  }

  // Start the session's Claude process with an input that stays open for later turns.
  private async startProcess(sessionId: string, live: LiveSession): Promise<void> {
    const row = this.requireSession(sessionId);
    // Attachments of every turn land in this one folder; allow it up front since the process outlives a turn.
    const uploadDir = join(this.config.uploadDir, sessionId);
    await mkdir(uploadDir, { recursive: true, mode: 0o700 });
    const options: Record<string, unknown> = {
      cwd: row.project_id,
      model: row.model,
      effort: row.effort_level === "default" ? undefined : row.effort_level,
      permissionMode: row.permission_mode,
      allowDangerouslySkipPermissions: true,
      pathToClaudeCodeExecutable: this.config.claudePath,
      settingSources: ["user", "project", "local"],
      includePartialMessages: true,
      additionalDirectories: [uploadDir],
      resume: row.sdk_session_id || undefined,
      canUseTool: (toolName: string, input: Record<string, unknown>, context: { signal?: AbortSignal } = {}) =>
        this.requestInteraction(sessionId, toolName, input, context.signal),
    };
    const input = new InputQueue();
    const agentQuery = query({ prompt: input as any, options: options as any });
    live.input = input;
    live.query = agentQuery;
    live.pump = this.pump(sessionId, live, agentQuery, input);
  }

  // Read the process's output for as long as it runs: turns, tool blocks and background tasks.
  private async pump(sessionId: string, live: LiveSession, agentQuery: any, input: InputQueue): Promise<void> {
    let failure: string | null = null;
    // The last turn was stopped by the user: the SDK then reports that turn's error result
    // once more when the process exits, which is not a failure worth showing.
    let stoppedLast = false;
    try {
      for await (const message of agentQuery) {
        live.internalWriteUntil = Date.now() + 3_000;
        const discoveredId = sdkSessionId(message);
        const current = this.db.getSession(sessionId);
        if (!current) break;
        if (discoveredId && current.sdk_session_id !== discoveredId) {
          this.db.updateSession(sessionId, { sdkSessionId: discoveredId, updatedAt: Date.now() });
          this.emitMetadata(sessionId);
        }
        if (startsWork(message)) { live.noticeOnly = false; stoppedLast = false; }
        // A task this process runs also reports how it ended (a stopped turn's command does so
        // right before the turn's own result); only a task it does not know is a bare notice.
        else if (isRecord(message) && message.type === "system" && message.subtype === "task_notification"
          && !live.tasks.isLive(String(message.task_id))) live.noticeOnly = true;
        // Claude answering on its own: a background task finished and it reports on it.
        if (!live.running && startsWork(message)) void this.beginTurn(sessionId, live, { text: "", uploadIds: [], trigger: "background_task" }, null);
        const delta = streamDeltaFromSdkMessage(message);
        if (delta) this.emit(sessionId, "assistant.delta", { text: delta });
        this.forwardStructuredMessage(sessionId, message);
        if (live.tasks.apply(message)) this.emitTasks(sessionId, live);
        // A stopped turn always ends at the next result, whatever notices came before it.
        if (isRecord(message) && message.type === "result" && live.noticeOnly && !live.interrupted) {
          live.noticeOnly = false;
        } else if (isRecord(message) && message.type === "result") {
          live.noticeOnly = false;
          if (live.running) stoppedLast = live.interrupted;
          this.finishTurn(sessionId, live, live.interrupted ? "interrupted" : "completed", {
            subtype: message.subtype,
            stopReason: message.stop_reason,
            durationMs: message.duration_ms,
            costUsd: message.total_cost_usd,
            isError: message.is_error,
          });
        }
        this.closeInputIfIdle(live);
      }
    } catch (error) {
      failure = redactSecrets(error instanceof Error ? error.message : String(error), this.config.sensitiveValues);
    } finally {
      input.end();
      if (live.input === input) { live.input = null; live.query = null; live.pump = null; }
      if (live.tasks.processEnded()) this.emitTasks(sessionId, live);
      if (live.running) {
        this.finishTurn(sessionId, live, live.interrupted ? "interrupted" : failure ? "failed" : "completed", failure ? { message: failure } : {});
      } else if (failure && !input.killed && !stoppedLast && this.db.getSession(sessionId)) {
        this.emit(sessionId, "command.error", { message: failure });
      }
    }
  }

  // Mark a turn as started and return a promise that settles when it ends.
  private beginTurn(sessionId: string, live: LiveSession, payload: Record<string, unknown>, keptTitle: string | null): Promise<void> {
    live.running = true;
    live.interrupted = false;
    this.runningCount += 1;
    this.db.updateSession(sessionId, { state: "running", updatedAt: Date.now() });
    this.emit(sessionId, "turn.started", payload);
    this.emitMetadata(sessionId);
    return new Promise((resolve) => { live.turn = { done: resolve, keptTitle }; });
  }

  // Settle the running turn, record how it ended and release whoever waits for it.
  private finishTurn(sessionId: string, live: LiveSession, outcome: TurnOutcome, payload: Record<string, unknown>): void {
    if (!live.running) return;
    const turn = live.turn;
    live.turn = null;
    live.running = false;
    live.interrupted = false;
    if (live.stopTimer) clearTimeout(live.stopTimer);
    live.stopTimer = null;
    this.runningCount = Math.max(0, this.runningCount - 1);
    for (const interaction of live.pending.values()) interaction.reject(new Error("Agent turn ended"));
    live.pending.clear();
    const row = this.db.getSession(sessionId);
    if (row) {
      this.db.updateSession(sessionId, { state: outcome === "completed" ? "idle" : outcome === "interrupted" ? "interrupted" : "error", updatedAt: Date.now() });
      this.emit(sessionId, outcome === "completed" ? "turn.completed" : outcome === "interrupted" ? "turn.interrupted" : "turn.failed", payload);
      if (turn?.keptTitle && row.sdk_session_id) {
        live.internalWriteUntil = Date.now() + 3_000;
        void renameSession(row.sdk_session_id, turn.keptTitle, { dir: row.project_id }).catch(() => undefined);
      }
      this.emitMetadata(sessionId);
    }
    turn?.done();
  }

  // Close the process's input once nothing is left for it to do, so it exits.
  private closeInputIfIdle(live: LiveSession): void {
    if (!live.running && live.tasks.liveCount() === 0) live.input?.end();
  }

  // Stop one background task through the live process.
  private async stopTask(sessionId: string, taskId: string): Promise<void> {
    this.requireSession(sessionId);
    const live = this.sessions.get(sessionId);
    if (!live?.query || !live.tasks.isLive(taskId)) throw new Error("This task is no longer running");
    await live.query.stopTask(taskId);
  }

  // Forward assistant, user, and tool blocks from the SDK as discrete events.
  private forwardStructuredMessage(sessionId: string, message: unknown): void {
    if (!isRecord(message)) return;
    if (message.type === "assistant" || message.type === "user") {
      const normalized = normalizeTranscriptMessage(message, this.config.sensitiveValues);
      if (!normalized) return;
      if (normalized.role === "assistant") this.emit(sessionId, "assistant.message", normalized);
      for (const block of normalized.blocks) {
        if (block.type === "tool_use") this.emit(sessionId, "tool.started", block);
        if (block.type === "tool_result") this.emit(sessionId, "tool.finished", block);
      }
    }
  }

  // Park a question or permission prompt and wait for the client to resolve it.
  private requestInteraction(
    sessionId: string,
    toolName: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const live = this.live(sessionId);
    const id = randomUUID();
    const isQuestion = toolName === "AskUserQuestion";
    this.db.updateSession(sessionId, { state: "waiting", updatedAt: Date.now() });
    return new Promise((resolve, reject) => {
      const pending: PendingInteraction = { id, kind: isQuestion ? "question" : "permission", input, resolve, reject };
      live.pending.set(id, pending);
      if (isQuestion) {
        this.emit(sessionId, "interaction.question", {
          interactionId: id,
          questions: normalizeQuestions(input.questions),
        });
      } else {
        this.emit(sessionId, "interaction.permission", {
          interactionId: id,
          toolName,
          input,
        });
      }
      signal?.addEventListener("abort", () => {
        if (live.pending.delete(id)) reject(new Error("Interaction cancelled"));
      }, { once: true });
    }).finally(() => {
      live.pending.delete(id);
      if (live.query) this.db.updateSession(sessionId, { state: "running", updatedAt: Date.now() });
    });
  }

  // Resolve a pending question with the answers the client chose.
  private answer(sessionId: string, interactionId: string, answers: Record<string, string[]>): void {
    const pending = this.live(sessionId).pending.get(interactionId);
    if (!pending || pending.kind !== "question") throw new Error("This question is no longer pending");
    const questions = normalizeQuestions(pending.input.questions);
    const encoded: Record<string, string> = {};
    for (const question of questions) {
      const selected = answers[question.question]?.map((value) => value.trim()).filter(Boolean) || [];
      if (selected.length === 0) throw new Error(`Please answer: ${question.header}`);
      if (!question.multiSelect && selected.length > 1) throw new Error(`${question.header} allows only one selection`);
      encoded[question.question] = selected.join(", ");
    }
    pending.resolve({ behavior: "allow", updatedInput: { questions: pending.input.questions, answers: encoded } });
    this.emit(sessionId, "interaction.resolved", { interactionId });
  }

  // Resolve a pending permission request with an allow or deny decision.
  private decidePermission(
    sessionId: string,
    interactionId: string,
    decision: "allow" | "deny",
    message?: string,
  ): void {
    const pending = this.live(sessionId).pending.get(interactionId);
    if (!pending || pending.kind !== "permission") throw new Error("This permission request is no longer pending");
    if (decision === "allow") pending.resolve({ behavior: "allow", updatedInput: pending.input });
    else pending.resolve({ behavior: "deny", message: message?.trim() || "User rejected this action" });
    this.emit(sessionId, "interaction.resolved", { interactionId });
  }

  // Apply a new permission mode to the running query and persist it.
  private async setMode(sessionId: string, mode: PermissionMode): Promise<void> {
    const row = this.requireSession(sessionId);
    const live = this.live(sessionId);
    if (live.query?.setPermissionMode) await live.query.setPermissionMode(mode);
    this.db.updateSession(row.id, { permissionMode: mode, updatedAt: Date.now() });
    this.emit(sessionId, "mode.changed", { mode });
    this.emitMetadata(sessionId);
  }

  // Switch the session model after checking it against the allowed list.
  private async setModel(sessionId: string, model: string): Promise<void> {
    const row = this.requireSession(sessionId);
    const allowed = await import("./models.js").then(({ configuredModels }) => configuredModels(this.config.claudeConfigDir));
    if (!allowed.includes(model)) throw new Error("Model is not in the settings.json allowlist");
    const live = this.live(sessionId);
    if (live.query?.setModel) await live.query.setModel(model);
    this.db.updateSession(row.id, { model, updatedAt: Date.now() });
    this.emitMetadata(sessionId);
  }

  // Apply a new reasoning effort level to the session and persist it.
  private async setEffort(sessionId: string, effort: EffortLevel): Promise<void> {
    const row = this.requireSession(sessionId);
    const live = this.live(sessionId);
    if (live.query?.applyFlagSettings) {
      await live.query.applyFlagSettings({ effortLevel: effort === "default" ? null : effort });
    }
    this.db.updateSession(row.id, { effortLevel: effort, updatedAt: Date.now() });
    this.emit(sessionId, "effort.changed", { effort });
    this.emitMetadata(sessionId);
  }

  // Stop the running turn and settle any pending interactions.
  private async interrupt(sessionId: string): Promise<void> {
    const live = this.sessions.get(sessionId);
    if (!live?.running) return;
    live.interrupted = true;
    for (const interaction of live.pending.values()) {
      interaction.resolve({ behavior: "deny", message: "User interrupted the turn" });
    }
    live.pending.clear();
    if (!live.query) return;
    // The turn normally ends with a result right after the interrupt. If none comes (the
    // process hangs or never answers), end the process so the session is not left running.
    if (!live.stopTimer) {
      live.stopTimer = setTimeout(() => this.forceStop(sessionId, live), this.stopGraceMs);
      // Never keep the server alive at shutdown just for this.
      live.stopTimer.unref();
    }
    try {
      // Also drop what is queued to run next (such as the notice of a background task that
      // finished meanwhile), or Claude would start a new turn the moment this one stops.
      if (live.query.interrupt) await live.query.interrupt({ cancelQueued: true });
      else if (live.query.close) live.query.close();
    } catch {
      // The query may already be exiting.
    }
  }

  // A stopped turn did not end in time: end its process and release the session.
  private forceStop(sessionId: string, live: LiveSession): void {
    live.stopTimer = null;
    if (!live.running || !live.interrupted) return;
    closeProcess(live);
    this.finishTurn(sessionId, live, "interrupted", { forced: true });
  }

  // Return the session row or throw when it does not exist.
  private requireSession(sessionId: string): SessionRecord {
    const row = this.db.getSession(sessionId);
    if (!row) throw new Error("Session not found");
    return row;
  }

  // Return the in-memory state of a session, creating it on first use.
  private live(sessionId: string): LiveSession {
    let live = this.sessions.get(sessionId);
    if (!live) {
      live = {
        seq: 0, events: [], eventBytes: 0, sockets: new Set(), query: null, input: null, pump: null,
        running: false, turn: null, pending: new Map(), interrupted: false, stopTimer: null, internalWriteUntil: 0,
        tasks: new BackgroundTasks(this.config.sensitiveValues), noticeOnly: false,
      };
      this.sessions.set(sessionId, live);
    }
    return live;
  }

  // Append an event to the bounded replay buffer and broadcast it to all sockets.
  private emit(sessionId: string, type: ServerEventType, payload: unknown): ServerEvent {
    const live = this.live(sessionId);
    const event: ServerEvent = { seq: ++live.seq, type, sessionId, payload, timestamp: Date.now() };
    const bytes = Buffer.byteLength(JSON.stringify(event));
    live.events.push(event);
    live.eventBytes += bytes;
    while (live.events.length > MAX_BUFFER_EVENTS || live.eventBytes > MAX_BUFFER_BYTES) {
      const removed = live.events.shift();
      if (!removed) break;
      live.eventBytes -= Buffer.byteLength(JSON.stringify(removed));
    }
    for (const socket of live.sockets) safeSend(socket, event);
    return event;
  }

  // Broadcast the session's current metadata.
  private emitMetadata(sessionId: string): void {
    const row = this.db.getSession(sessionId);
    if (row) this.emit(sessionId, "session.metadata", this.decorate(sessionDto(row)));
  }

  // Broadcast the session's background task list (and the count the sidebar shows).
  private emitTasks(sessionId: string, live: LiveSession): void {
    this.emit(sessionId, "tasks.changed", { tasks: live.tasks.list() } satisfies TasksChangedDto);
    this.emitMetadata(sessionId);
  }

  // Build the current session metadata event without adding it to the buffer.
  private ephemeralMetadata(sessionId: string, live: LiveSession): ServerEvent {
    return this.ephemeral(sessionId, live, "session.metadata", this.decorate(sessionDto(this.requireSession(sessionId))));
  }

  // Build an event that describes current state for one socket, without adding it to the buffer.
  private ephemeral(sessionId: string, live: LiveSession, type: ServerEventType, payload: unknown): ServerEvent {
    return { seq: live.seq, type, sessionId, payload, timestamp: Date.now() };
  }
}

// Build the SDK user message: the message text, inline images, and paths of attached files.
async function buildUserMessage(text: string, uploads: UploadRecord[]): Promise<SDKUserMessage> {
  const images = uploads.filter((upload) => IMAGE_MIMES.has(upload.mime));
  const files = uploads.filter((upload) => !IMAGE_MIMES.has(upload.mime));
  const attachmentText = files.length
    ? `\n\nAttached files available on this computer:\n${files.map((file) => `- ${file.display_name}: ${file.storage_path}`).join("\n")}`
    : "";
  const blocks: Array<Record<string, unknown>> = [];
  if (text || attachmentText) blocks.push({ type: "text", text: `${text}${attachmentText}` });
  for (const image of images) {
    blocks.push({
      type: "image",
      source: { type: "base64", media_type: image.mime, data: (await readFile(image.storage_path)).toString("base64") },
    });
  }
  return { type: "user", parent_tool_use_id: null, message: { role: "user", content: blocks as any } };
}

// The prompt stream of a session's Claude process: turns are pushed in as they are sent, and
// ending it lets the process exit once it has finished what it is doing.
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private readonly items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  ended = false;
  // The process was ended on purpose, so its exit is not an error to report.
  killed = false;

  // Queue one user message for the process.
  push(message: SDKUserMessage): void {
    if (this.ended) throw new Error("The Claude process is shutting down. Try again");
    this.items.push(message);
    this.wake?.();
  }

  // Close the stream after anything already queued.
  end(): void {
    this.ended = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (this.items.length) yield this.items.shift()!;
      if (this.ended) return;
      await new Promise<void>((resolve) => { this.wake = () => { this.wake = null; resolve(); }; });
    }
  }
}

// End a session's Claude process, and with it any background tasks it still runs.
function closeProcess(live: LiveSession): void {
  if (live.input) live.input.killed = true;
  live.input?.end();
  try {
    live.query?.close?.();
  } catch {
    // Already gone.
  }
}

// Whether an SDK message shows the main model producing output, i.e. a turn is under way.
// A background subagent's messages (they name the tool call that started it) do not count:
// it keeps working after the turn that launched it has ended.
function startsWork(message: unknown): boolean {
  return isRecord(message) && (message.type === "assistant" || message.type === "stream_event") && !message.parent_tool_use_id;
}

// Coerce raw question input into a bounded list of question DTOs.
function normalizeQuestions(value: unknown): QuestionDto[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).slice(0, 4).map((question) => ({
    question: String(question.question || ""),
    header: String(question.header || "Question").slice(0, 24),
    multiSelect: question.multiSelect === true,
    options: Array.isArray(question.options) ? question.options.filter(isRecord).slice(0, 8).map((option) => ({
      label: String(option.label || ""), description: String(option.description || ""),
    })) : [],
  }));
}

// Derive a one-line session title from the first message text.
function summarizeTitle(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine || "New session";
}

// Serialize an event to a socket, ignoring sockets that are closed or failing.
function safeSend(socket: WebSocket, value: unknown): void {
  if (socket.readyState !== 1) return;
  try {
    socket.send(JSON.stringify(value));
  } catch {
    // Socket cleanup is handled by the close event.
  }
}

// Check that a value is a plain, non-array object.
function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Check whether a path currently resolves to a directory.
async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
