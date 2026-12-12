import { describe, expect, it } from "vitest";
import { BackgroundTasks } from "../../src/server/session/background-tasks.js";

const started = (taskId: string, extra: Record<string, unknown> = {}) => ({
  type: "system", subtype: "task_started", task_id: taskId, description: `run ${taskId}`, task_type: "local_bash",
  tool_use_id: `tool-${taskId}`, is_backgrounded: true, ...extra,
});

describe("background task tracking", () => {
  it("lists a background shell command and settles it from its notification", () => {
    const tasks = new BackgroundTasks();
    expect(tasks.apply(started("a"))).toBe(true);
    expect(tasks.list()).toMatchObject([{ id: "a", kind: "shell", status: "running", description: "run a", toolUseId: "tool-a" }]);
    expect(tasks.liveCount()).toBe(1);
    tasks.apply({ type: "system", subtype: "task_updated", task_id: "a", patch: { status: "killed", end_time: 5 } });
    tasks.apply({ type: "system", subtype: "task_notification", task_id: "a", status: "stopped", summary: "Stopped by user" });
    expect(tasks.list()).toMatchObject([{ id: "a", status: "stopped", endedAt: 5, summary: "Stopped by user" }]);
    expect(tasks.liveCount()).toBe(0);
    expect(tasks.isLive("a")).toBe(false);
  });

  it("hides foreground and housekeeping tasks until one moves to the background", () => {
    const tasks = new BackgroundTasks();
    expect(tasks.apply(started("fg", { is_backgrounded: false }))).toBe(false);
    expect(tasks.apply(started("ambient", { ambient: true }))).toBe(false);
    expect(tasks.list()).toEqual([]);
    expect(tasks.apply({ type: "system", subtype: "task_updated", task_id: "fg", patch: { is_backgrounded: true } })).toBe(true);
    expect(tasks.list().map((task) => task.id)).toEqual(["fg"]);
  });

  it("adopts tasks it only sees in the live set and finishes ones that left it", () => {
    const tasks = new BackgroundTasks();
    tasks.apply(started("a"));
    tasks.apply({ type: "system", subtype: "background_tasks_changed", tasks: [
      { task_id: "b", task_type: "local_agent", description: "review", start_time: 10 },
      { task_id: "watcher", task_type: "monitor_mcp", description: "watch", ambient: true },
    ] });
    const list = tasks.list();
    expect(list.find((task) => task.id === "b")).toMatchObject({ kind: "subagent", status: "running", startedAt: 10 });
    expect(list.find((task) => task.id === "a")).toMatchObject({ status: "completed" });
    expect(list.some((task) => task.id === "watcher")).toBe(false);
  });

  it("marks running tasks stopped when the process ends and redacts free text", () => {
    const tasks = new BackgroundTasks(["https://private.example"]);
    tasks.apply(started("a", { description: "curl https://private.example/x", subagent_type: "Explore", task_type: "local_agent" }));
    expect(tasks.list()[0]).toMatchObject({ kind: "subagent · Explore" });
    expect(tasks.list()[0].description).not.toContain("private.example");
    expect(tasks.processEnded()).toBe(true);
    expect(tasks.list()[0].status).toBe("stopped");
  });

  it("keeps only the most recent finished tasks", () => {
    const tasks = new BackgroundTasks();
    for (let index = 0; index < 25; index += 1) {
      tasks.apply(started(`t${index}`));
      tasks.apply({ type: "system", subtype: "task_updated", task_id: `t${index}`, patch: { status: "completed", end_time: index } });
    }
    const list = tasks.list();
    expect(list).toHaveLength(20);
    expect(list[0].id).toBe("t24");
  });
});
