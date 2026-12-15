import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  scenario: "success" as "success" | "question" | "permission" | "blocking" | "error" | "background" | "resume-notice"
    | "stop-command" | "stop-subagent" | "stop-unanswered",
  stopRequested: null as null | (() => void),
  inputClosed: false,
  lastPermissionResult: null as any,
  calls: [] as Array<{ resume?: string; effort?: string; streaming: boolean }>,
  controls: null as null | {
    interrupt: ReturnType<typeof vi.fn>;
    setPermissionMode: ReturnType<typeof vi.fn>;
    setModel: ReturnType<typeof vi.fn>;
    applyFlagSettings: ReturnType<typeof vi.fn>;
    stopTask: ReturnType<typeof vi.fn>;
  },
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ prompt, options }: any) => {
    mockState.calls.push({ resume: options.resume, effort: options.effort, streaming: Boolean(prompt?.[Symbol.asyncIterator]) });
    let interrupted = false;
    const stopped = new Promise<void>((resolve) => { mockState.stopRequested = resolve; });
    let onInterrupt = () => {};
    const interruptSeen = new Promise<void>((resolve) => { onInterrupt = resolve; });
    let onClose = () => {};
    const closed = new Promise<void>((resolve) => { onClose = resolve; });
    const generator = (async function* () {
      yield { type: "system", subtype: "init", session_id: "11111111-1111-4111-8111-111111111111" };
      if (mockState.scenario === "background") {
        // Like the real CLI: read turns from the open input, keep a background task alive
        // across them, and leave once it is stopped and the input closes.
        const sid = "11111111-1111-4111-8111-111111111111";
        const input = prompt[Symbol.asyncIterator]();
        await input.next();
        yield { type: "system", subtype: "background_tasks_changed", session_id: sid, tasks: [{ task_id: "bg1", task_type: "local_bash", description: "Watch the build" }] };
        yield { type: "system", subtype: "task_started", session_id: sid, task_id: "bg1", tool_use_id: "toolu_1", description: "Watch the build", task_type: "local_bash", is_backgrounded: true };
        yield { type: "assistant", uuid: "bg-1", session_id: sid, message: { role: "assistant", content: [{ type: "text", text: "started" }] } };
        yield { type: "result", subtype: "success", session_id: sid, is_error: false };
        const second = await input.next();
        if (!second.done) {
          yield { type: "assistant", uuid: "bg-2", session_id: sid, message: { role: "assistant", content: [{ type: "text", text: "still here" }] } };
          yield { type: "result", subtype: "success", session_id: sid, is_error: false };
        }
        await stopped;
        yield { type: "system", subtype: "background_tasks_changed", session_id: sid, tasks: [] };
        yield { type: "system", subtype: "task_updated", session_id: sid, task_id: "bg1", patch: { status: "killed", end_time: Date.now() } };
        yield { type: "system", subtype: "task_notification", session_id: sid, task_id: "bg1", status: "stopped", summary: "Stopped", output_file: "" };
        mockState.inputClosed = (await input.next()).done === true;
        return;
      }
      // The three below replay what CLI 2.1.317 sends around an interrupt.
      if (mockState.scenario === "stop-command") {
        // Stop pressed while a long foreground command runs: the command reports that it
        // was stopped right before the turn's result. The process then exits, and the SDK
        // raises that error result once more.
        const sid = "11111111-1111-4111-8111-111111111111";
        const input = prompt[Symbol.asyncIterator]();
        await input.next();
        yield { type: "assistant", uuid: "sc-1", session_id: sid, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "sleep 40" } }] } };
        yield { type: "system", subtype: "task_started", session_id: sid, task_id: "fg1", task_type: "local_bash", is_backgrounded: false };
        await interruptSeen;
        yield { type: "system", subtype: "task_notification", session_id: sid, task_id: "fg1", status: "stopped", summary: "", output_file: "" };
        yield { type: "user", uuid: "sc-2", session_id: sid, parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } };
        yield { type: "result", subtype: "error_during_execution", session_id: sid, stop_reason: "tool_use", is_error: true };
        mockState.inputClosed = (await input.next()).done === true;
        throw new Error("Claude Code returned an error result: [ede_diagnostic] stop_reason=tool_use");
      }
      if (mockState.scenario === "stop-subagent") {
        // A turn launches a background subagent and ends; the subagent keeps reporting.
        const sid = "11111111-1111-4111-8111-111111111111";
        const input = prompt[Symbol.asyncIterator]();
        await input.next();
        yield { type: "assistant", uuid: "ss-1", session_id: sid, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Agent", input: {} }] } };
        yield { type: "system", subtype: "task_started", session_id: sid, task_id: "ag1", tool_use_id: "toolu_1", description: "Explore", task_type: "local_agent", is_backgrounded: true };
        yield { type: "result", subtype: "success", session_id: sid, is_error: false };
        yield { type: "assistant", uuid: "ss-2", session_id: sid, parent_tool_use_id: "toolu_1", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "ls" } }] } };
        await stopped;
        yield { type: "system", subtype: "task_notification", session_id: sid, task_id: "ag1", status: "stopped", summary: "Stopped", output_file: "" };
        await input.next();
        return;
      }
      if (mockState.scenario === "stop-unanswered") {
        // The process never reacts to the interrupt; only closing it ends the stream.
        yield { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "busy" } } };
        await closed;
        return;
      }
      if (mockState.scenario === "question") {
        mockState.lastPermissionResult = await options.canUseTool("AskUserQuestion", {
          questions: [{ question: "Which mode?", header: "Mode", multiSelect: true, options: [
            { label: "Fast", description: "Quick" }, { label: "Safe", description: "Careful" },
          ] }],
        }, {});
      }
      if (mockState.scenario === "permission") {
        mockState.lastPermissionResult = await options.canUseTool("Bash", { command: "pwd" }, {});
      }
      if (mockState.scenario === "blocking") {
        while (!interrupted) await new Promise((resolve) => setTimeout(resolve, 5));
        return;
      }
      if (mockState.scenario === "resume-notice") {
        // A resumed CLI first reports a task left unfinished, closing that with an empty result.
        yield { type: "system", subtype: "task_notification", session_id: "11111111-1111-4111-8111-111111111111", task_id: "old", status: "stopped", summary: "Unfinished at resume", output_file: "" };
        yield { type: "result", subtype: "success", session_id: "11111111-1111-4111-8111-111111111111", stop_reason: null, is_error: false };
      }
      if (mockState.scenario === "error") throw new Error("gateway https://secret-gateway.local failed");
      yield { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hello" } } };
      yield { type: "assistant", uuid: "message-1", session_id: "11111111-1111-4111-8111-111111111111", message: {
        role: "assistant", content: [{ type: "text", text: "hello" }],
      } };
      yield { type: "result", subtype: "success", session_id: "11111111-1111-4111-8111-111111111111", is_error: false };
    })();
    const controls = {
      interrupt: vi.fn(async (_options?: { cancelQueued?: boolean }) => { interrupted = true; onInterrupt(); }),
      setPermissionMode: vi.fn(async () => undefined),
      setModel: vi.fn(async () => undefined),
      applyFlagSettings: vi.fn(async () => undefined),
      stopTask: vi.fn(async () => { mockState.stopRequested?.(); }),
    };
    mockState.controls = controls;
    return Object.assign(generator, { ...controls, close: vi.fn(() => { interrupted = true; onClose(); }) });
  },
}));

import { AgentManager } from "../../src/server/session/agent-manager.js";
import { AppDatabase } from "../../src/server/data/db.js";
import type { RuntimeConfig } from "../../src/server/infra/config.js";

describe("AgentManager with a fake Claude SDK transport", () => {
  beforeEach(() => {
    mockState.scenario = "success";
    mockState.lastPermissionResult = null;
    mockState.calls = [];
    mockState.controls = null;
    mockState.stopRequested = null;
    mockState.inputClosed = false;
  });

  it("creates, streams and persists a resumable SDK session", async () => {
    const fixture = await createFixture();
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "hello" });
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "continue" });
    const session = fixture.db.getSession(fixture.sessionId)!;
    expect(session.sdk_session_id).toBe("11111111-1111-4111-8111-111111111111");
    expect(session.state).toBe("idle");
    expect(fixture.frames.some((frame) => frame.type === "assistant.delta")).toBe(true);
    expect(fixture.frames.some((frame) => frame.type === "turn.completed")).toBe(true);
    expect(mockState.calls.every((call) => call.streaming)).toBe(true);
    expect(mockState.calls[1].resume).toBe(session.sdk_session_id);
    fixture.db.close();
  });

  it("pauses for a multi-select answer and returns comma-separated labels", async () => {
    mockState.scenario = "question";
    const fixture = await createFixture();
    const running = fixture.manager.command(fixture.sessionId, { type: "send", text: "ask me" });
    const event = await waitForFrame(fixture.frames, "interaction.question");
    await fixture.manager.command(fixture.sessionId, {
      type: "answer", interactionId: event.payload.interactionId,
      answers: { "Which mode?": ["Fast", "Safe"] },
    });
    await running;
    expect(mockState.lastPermissionResult.updatedInput.answers).toEqual({ "Which mode?": "Fast, Safe" });
    fixture.db.close();
  });

  it("forwards a normal tool approval and resumes the turn", async () => {
    mockState.scenario = "permission";
    const fixture = await createFixture();
    const running = fixture.manager.command(fixture.sessionId, { type: "send", text: "run pwd" });
    const event = await waitForFrame(fixture.frames, "interaction.permission");
    await fixture.manager.command(fixture.sessionId, {
      type: "permission", interactionId: event.payload.interactionId, decision: "allow",
    });
    await running;
    expect(mockState.lastPermissionResult).toMatchObject({ behavior: "allow", updatedInput: { command: "pwd" } });
    fixture.db.close();
  });

  it("switches mode through the live SDK control channel and can stop a turn", async () => {
    mockState.scenario = "blocking";
    const fixture = await createFixture();
    const running = fixture.manager.command(fixture.sessionId, { type: "send", text: "keep working" });
    await waitFor(() => mockState.controls !== null);
    await fixture.manager.command(fixture.sessionId, { type: "set_mode", mode: "plan" });
    expect(mockState.controls?.setPermissionMode).toHaveBeenCalledWith("plan");
    expect(fixture.db.getSession(fixture.sessionId)?.permission_mode).toBe("plan");
    await fixture.manager.command(fixture.sessionId, { type: "set_effort", effort: "high" });
    expect(mockState.controls?.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: "high" });
    expect(fixture.db.getSession(fixture.sessionId)?.effort_level).toBe("high");
    await fixture.manager.command(fixture.sessionId, { type: "interrupt" });
    await running;
    // Stopping also drops whatever is queued to run next, so Claude does not start again at once.
    expect(mockState.controls?.interrupt).toHaveBeenCalledWith({ cancelQueued: true });
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("interrupted");
    expect(fixture.frames.some((frame) => frame.type === "turn.interrupted")).toBe(true);
    fixture.db.close();
  });

  it("ends a stopped turn whose running command reports it was stopped before the result", async () => {
    mockState.scenario = "stop-command";
    const fixture = await createFixture();
    const running = fixture.manager.command(fixture.sessionId, { type: "send", text: "run something long" });
    await waitForFrame(fixture.frames, "tool.started");
    await fixture.manager.command(fixture.sessionId, { type: "interrupt" });
    await running;
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("interrupted");
    expect(fixture.frames.filter((frame) => frame.type === "turn.interrupted")).toHaveLength(1);
    // The process then exits; the error result the SDK raises again for the stopped turn is not shown.
    await waitFor(() => mockState.inputClosed);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fixture.frames.some((frame) => frame.type === "command.error")).toBe(false);
    fixture.db.close();
  });

  it("keeps the session idle while only a background subagent reports", async () => {
    mockState.scenario = "stop-subagent";
    const fixture = await createFixture();
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "explore in the background" });
    await waitFor(() => fixture.frames.some((frame) => frame.type === "tool.started" && frame.payload.toolUseId === "toolu_2"));
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("idle");
    expect(fixture.frames.filter((frame) => frame.type === "turn.started")).toHaveLength(1);
    // Its own Stop in the tasks tray ends it; no turn was ever running to get stuck.
    await fixture.manager.command(fixture.sessionId, { type: "stop_task", taskId: "ag1" });
    await waitFor(() => fixture.frames.filter((frame) => frame.type === "tasks.changed").at(-1)?.payload.tasks[0]?.status === "stopped");
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("idle");
    fixture.db.close();
  });

  it("ends the process when a stopped turn never reports that it ended", async () => {
    mockState.scenario = "stop-unanswered";
    const fixture = await createFixture([], 30);
    const running = fixture.manager.command(fixture.sessionId, { type: "send", text: "hang" });
    await waitForFrame(fixture.frames, "assistant.delta");
    await fixture.manager.command(fixture.sessionId, { type: "interrupt" });
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("running");
    await running;
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("interrupted");
    expect(fixture.frames.filter((frame) => frame.type === "turn.interrupted")).toHaveLength(1);
    expect(fixture.frames.some((frame) => frame.type === "command.error")).toBe(false);
    // The session is usable again: the next message starts a fresh process.
    mockState.scenario = "success";
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "hello" });
    expect(mockState.calls).toHaveLength(2);
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("idle");
    fixture.db.close();
  });

  it("persists an effort level and supplies it to the next query", async () => {
    const fixture = await createFixture();
    await fixture.manager.command(fixture.sessionId, { type: "set_effort", effort: "medium" });
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "use medium effort" });
    expect(mockState.calls[0].effort).toBe("medium");
    expect(fixture.frames.some((frame) => frame.type === "effort.changed")).toBe(true);
    fixture.db.close();
  });

  it("redacts configured gateway details from failures", async () => {
    mockState.scenario = "error";
    const fixture = await createFixture(["https://secret-gateway.local"]);
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "fail" });
    const failed = fixture.frames.find((frame) => frame.type === "turn.failed");
    expect(failed.payload.message).toContain("[REDACTED]");
    expect(failed.payload.message).not.toContain("secret-gateway");
    fixture.db.close();
  });

  it("keeps the process for later turns while a background task runs, and stops the task", async () => {
    mockState.scenario = "background";
    const fixture = await createFixture();
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "start a watcher" });
    // The turn is over even though the process (and its task) keeps running.
    expect(fixture.db.getSession(fixture.sessionId)?.state).toBe("idle");
    const listed = fixture.frames.filter((frame) => frame.type === "tasks.changed").at(-1);
    expect(listed.payload.tasks).toMatchObject([{ id: "bg1", kind: "shell", status: "running", description: "Watch the build" }]);
    const metadata = fixture.frames.filter((frame) => frame.type === "session.metadata").at(-1);
    expect(metadata.payload.backgroundTasks).toBe(1);

    // A second message goes to the same process instead of starting a new one.
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "anything new?" });
    expect(mockState.calls).toHaveLength(1);
    expect(fixture.frames.filter((frame) => frame.type === "turn.completed")).toHaveLength(2);

    await fixture.manager.command(fixture.sessionId, { type: "stop_task", taskId: "bg1" });
    expect(mockState.controls?.stopTask).toHaveBeenCalledWith("bg1");
    await waitFor(() => mockState.inputClosed);
    const final = fixture.frames.filter((frame) => frame.type === "tasks.changed").at(-1);
    expect(final.payload.tasks).toMatchObject([{ id: "bg1", status: "stopped", summary: "Stopped" }]);
    await expect(fixture.manager.command(fixture.sessionId, { type: "stop_task", taskId: "bg1" })).rejects.toThrow("no longer running");
    fixture.db.close();
  });

  it("does not end the turn at the result that closes a resume notice", async () => {
    mockState.scenario = "resume-notice";
    const fixture = await createFixture();
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "hello again" });
    const completed = fixture.frames.filter((frame) => frame.type === "turn.completed");
    expect(completed).toHaveLength(1);
    expect(fixture.frames.filter((frame) => frame.type === "turn.started")).toHaveLength(1);
    const reply = fixture.frames.findIndex((frame) => frame.type === "assistant.message");
    expect(reply).toBeGreaterThan(-1);
    expect(fixture.frames.indexOf(completed[0])).toBeGreaterThan(reply);
    fixture.db.close();
  });

  it("replays buffered events after a websocket reconnect", async () => {
    const fixture = await createFixture();
    await fixture.manager.command(fixture.sessionId, { type: "send", text: "hello" });
    const replayed: any[] = [];
    fixture.manager.connect(fixture.sessionId, {
      readyState: 1, send: (value: string) => replayed.push(JSON.parse(value)),
    } as any, 1);
    expect(replayed.some((frame) => frame.seq > 1 && frame.type === "turn.completed")).toBe(true);
    fixture.db.close();
  });
});

async function createFixture(sensitiveValues: string[] = [], stopGraceMs?: number) {
  const dir = await mkdtemp(join(tmpdir(), "remoter-agent-"));
  const db = new AppDatabase(join(dir, "test.sqlite3"));
  const session = db.createDraftSession(dir, "fake-model", "default");
  const config: RuntimeConfig = {
    dataDir: dir, databasePath: join(dir, "test.sqlite3"), uploadDir: join(dir, "uploads"), logDir: join(dir, "logs"),
    claudeConfigDir: dir, host: "127.0.0.1", port: 0, claudePath: "/bin/echo", projectRoot: dir,
    localHostname: "localhost", maxActiveSessions: 3,
    sensitiveValues,
    auth: { passwordSalt: "x", passwordHash: "x", sessionSecret: "x" },
  };
  const manager = new AgentManager(config, db, stopGraceMs);
  const frames: any[] = [];
  const socket = { readyState: 1, send: (value: string) => frames.push(JSON.parse(value)) } as any;
  manager.connect(session.id, socket);
  return { db, manager, sessionId: session.id, frames };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for condition");
}

async function waitForFrame(frames: any[], type: string): Promise<any> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const found = frames.find((frame) => frame.type === type);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${type}`);
}
