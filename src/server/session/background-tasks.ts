// Tracks the background tasks a session's Claude process reports (shell commands, subagents, ...).
import type { BackgroundTaskDto, BackgroundTaskStatus } from "../../shared/protocol.js";
import { redactSecrets } from "../infra/config.js";

const FRIENDLY_KINDS: Record<string, string> = {
  local_bash: "shell",
  local_agent: "subagent",
  remote_agent: "remote agent",
  local_workflow: "workflow",
  monitor_mcp: "monitor",
};
// Finished tasks stay listed so the reader can see how they ended, up to this many.
const MAX_FINISHED = 20;

interface TrackedTask extends BackgroundTaskDto {
  // Started in the foreground (the tool call waits on it); listed only once moved to the background.
  background: boolean;
}

export class BackgroundTasks {
  private readonly tasks = new Map<string, TrackedTask>();

  constructor(private readonly sensitiveValues: readonly string[] = []) {}

  // Fold one SDK message into the task list. Returns true when the visible list changed.
  apply(message: unknown): boolean {
    if (!isRecord(message) || message.type !== "system" || typeof message.subtype !== "string") return false;
    switch (message.subtype) {
      case "task_started": return this.started(message);
      case "task_updated": return this.updated(message);
      case "task_progress": return this.progressed(message);
      case "task_notification": return this.notified(message);
      case "background_tasks_changed": return this.level(message);
      default: return false;
    }
  }

  // The tasks to show: running ones first, then the most recently finished, newest first.
  list(): BackgroundTaskDto[] {
    const visible = [...this.tasks.values()].filter((task) => task.background);
    const live = visible.filter((task) => isLive(task.status)).sort((a, b) => b.startedAt - a.startedAt);
    const done = visible.filter((task) => !isLive(task.status)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    return [...live, ...done.slice(0, MAX_FINISHED)].map(({ background: _background, ...task }) => task);
  }

  // How many listed tasks are still running or paused.
  liveCount(): number {
    return [...this.tasks.values()].filter((task) => task.background && isLive(task.status)).length;
  }

  // Whether the task exists and can still be stopped.
  isLive(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    return Boolean(task && isLive(task.status));
  }

  // The Claude process went away: whatever it still ran is gone with it.
  processEnded(): boolean {
    let changed = false;
    for (const task of this.tasks.values()) {
      if (!isLive(task.status)) continue;
      task.status = "stopped";
      task.endedAt = Date.now();
      changed = true;
    }
    this.trim();
    return changed;
  }

  private started(message: Record<string, any>): boolean {
    if (typeof message.task_id !== "string" || message.ambient === true || message.skip_transcript === true) return false;
    const existing = this.tasks.get(message.task_id);
    const task: TrackedTask = existing ?? {
      id: message.task_id, kind: "task", description: "", status: "running", startedAt: Date.now(), endedAt: null,
      toolUseId: null, summary: null, background: false,
    };
    task.kind = friendlyKind(message.task_type, message.subagent_type);
    task.description = this.text(message.description) || task.description;
    task.toolUseId = typeof message.tool_use_id === "string" ? message.tool_use_id : task.toolUseId;
    // Only shell commands and subagents can run in the foreground; every other kind is background work.
    task.background = task.background || message.is_backgrounded !== false;
    this.tasks.set(task.id, task);
    return task.background;
  }

  private updated(message: Record<string, any>): boolean {
    const task = typeof message.task_id === "string" ? this.tasks.get(message.task_id) : undefined;
    if (!task || !isRecord(message.patch)) return false;
    const patch = message.patch;
    const wasVisible = task.background;
    if (typeof patch.description === "string") task.description = this.text(patch.description);
    if (patch.is_backgrounded === true) task.background = true;
    const status = statusOf(patch.status);
    if (status) task.status = status;
    if (typeof patch.end_time === "number") task.endedAt = patch.end_time;
    else if (status && !isLive(status) && task.endedAt === null) task.endedAt = Date.now();
    if (typeof patch.error === "string" && patch.error) task.summary = this.text(patch.error);
    this.trim();
    return wasVisible || task.background;
  }

  private progressed(message: Record<string, any>): boolean {
    const task = typeof message.task_id === "string" ? this.tasks.get(message.task_id) : undefined;
    if (!task || typeof message.description !== "string") return false;
    const description = this.text(message.description);
    if (!description || description === task.description) return false;
    task.description = description;
    return task.background;
  }

  private notified(message: Record<string, any>): boolean {
    const task = typeof message.task_id === "string" ? this.tasks.get(message.task_id) : undefined;
    const status = statusOf(message.status);
    // A resumed process re-reports tasks that already ended; keep how they really ended.
    if (!task || !status || (!isLive(task.status) && task.endedAt !== null && task.summary !== null)) return false;
    task.status = status;
    task.endedAt = task.endedAt ?? Date.now();
    if (typeof message.summary === "string" && message.summary) task.summary = this.text(message.summary);
    this.trim();
    return task.background;
  }

  // The full set of live background tasks: adopt any we missed, and settle any no longer in it.
  private level(message: Record<string, any>): boolean {
    if (!Array.isArray(message.tasks)) return false;
    const live = new Set<string>();
    let changed = false;
    for (const entry of message.tasks) {
      if (!isRecord(entry) || typeof entry.task_id !== "string" || entry.ambient === true) continue;
      live.add(entry.task_id);
      const task = this.tasks.get(entry.task_id);
      if (task) {
        if (!task.background) { task.background = true; changed = true; }
        continue;
      }
      this.tasks.set(entry.task_id, {
        id: entry.task_id, kind: friendlyKind(entry.task_type), description: this.text(entry.description),
        status: "running", startedAt: typeof entry.start_time === "number" ? entry.start_time : Date.now(),
        endedAt: null, toolUseId: null, summary: null, background: true,
      });
      changed = true;
    }
    // A task_notification normally follows with the exact outcome; until then it simply finished.
    for (const task of this.tasks.values()) {
      if (!task.background || !isLive(task.status) || live.has(task.id)) continue;
      task.status = "completed";
      task.endedAt = Date.now();
      changed = true;
    }
    this.trim();
    return changed;
  }

  // Forget the oldest finished tasks beyond what the list shows.
  private trim(): void {
    const finished = [...this.tasks.values()].filter((task) => !isLive(task.status))
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    for (const task of finished.slice(MAX_FINISHED)) this.tasks.delete(task.id);
  }

  // Bound and redact free text that came from the CLI.
  private text(value: unknown): string {
    if (typeof value !== "string") return "";
    const text = redactSecrets(value, this.sensitiveValues).trim();
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  }
}

function friendlyKind(taskType: unknown, subagentType?: unknown): string {
  if (typeof subagentType === "string" && subagentType) return `subagent · ${subagentType}`;
  if (typeof taskType !== "string" || !taskType) return "task";
  return FRIENDLY_KINDS[taskType] ?? taskType.replace(/_/g, " ");
}

// Map the SDK's various status words onto the ones the client shows.
function statusOf(value: unknown): BackgroundTaskStatus | null {
  switch (value) {
    case "pending": case "running": return "running";
    case "paused": return "paused";
    case "completed": return "completed";
    case "failed": return "failed";
    case "killed": case "stopped": return "stopped";
    default: return null;
  }
}

function isLive(status: BackgroundTaskStatus): boolean {
  return status === "running" || status === "paused";
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
