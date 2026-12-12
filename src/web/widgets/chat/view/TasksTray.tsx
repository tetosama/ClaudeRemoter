// Background tasks of the session (shell commands, subagents, ...) above the composer, each stoppable.
import { useEffect, useState } from "react";
import { Bot, ChevronRight, Layers, LoaderCircle, Square, Terminal } from "lucide-react";
import { duration } from "@/shared/lib/format";
import type { BackgroundTaskDto, BackgroundTaskStatus } from "@shared/protocol";

const STATUS_LABELS: Record<BackgroundTaskStatus, string> = {
  running: "Running", paused: "Paused", completed: "Completed", failed: "Failed", stopped: "Stopped",
};

// A one-line summary that expands into the task list. Hidden while the session has no tasks.
export function TasksTray({ tasks, onStop }: { tasks: BackgroundTaskDto[]; onStop: (taskId: string) => void }) {
  const [open, setOpen] = useState(false);
  // Finished tasks the reader cleared from view; the server still remembers them.
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [stopping, setStopping] = useState<Set<string>>(new Set());
  const visible = tasks.filter((task) => !cleared.has(task.id));
  const running = visible.filter((task) => isLive(task.status));
  const finished = visible.length - running.length;
  // Tick once a second so running times stay current.
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!running.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running.length]);
  if (!visible.length) return null;

  const stop = (taskId: string) => {
    setStopping((current) => new Set(current).add(taskId));
    onStop(taskId);
    // If the stop never lands (the error shows above the composer), let them try again.
    window.setTimeout(() => setStopping((current) => { const next = new Set(current); next.delete(taskId); return next; }), 8000);
  };
  const label = running.length
    ? `${running.length} background task${running.length === 1 ? "" : "s"} running`
    : `${finished} background task${finished === 1 ? "" : "s"} finished`;
  return <div className={`tasks-tray ${open ? "open" : ""}`}>
    <button className="tasks-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ChevronRight size={14} className="tasks-chevron" />
      {running.length ? <LoaderCircle size={14} className="spin tasks-live" /> : <Layers size={14} />}
      <span>{label}</span>
      {running.length > 0 && finished > 0 && <em>· {finished} finished</em>}
    </button>
    {open && <ul className="tasks-list" aria-label="Background tasks">
      {visible.map((task) => <li key={task.id} className={`task-row ${task.status}`}>
        <span className="task-icon" aria-hidden="true">{task.kind.startsWith("subagent") ? <Bot size={14} /> : <Terminal size={14} />}</span>
        <div className="task-text">
          <strong title={task.description}>{task.description || task.id}</strong>
          <small>
            <span className={`task-status ${task.status}`}>{STATUS_LABELS[task.status]}</span>
            {" · "}{task.kind}{" · "}{duration((task.endedAt ?? Date.now()) - task.startedAt)}
            {task.summary && task.summary !== task.description && !isLive(task.status) && <span className="task-summary" title={task.summary}> · {task.summary}</span>}
          </small>
        </div>
        {isLive(task.status) && <button className="btn ghost task-stop" onClick={() => stop(task.id)} disabled={stopping.has(task.id)}
          aria-label={`Stop ${task.description || task.id}`} title="Stop this task">
          {stopping.has(task.id) ? <LoaderCircle size={13} className="spin" /> : <Square size={11} fill="currentColor" />}Stop
        </button>}
      </li>)}
      {finished > 0 && <li className="tasks-footer"><button className="btn ghost" onClick={() => {
        setCleared((current) => new Set([...current, ...visible.filter((task) => !isLive(task.status)).map((task) => task.id)]));
      }}>Clear finished</button></li>}
    </ul>}
  </div>;
}

function isLive(status: BackgroundTaskStatus): boolean {
  return status === "running" || status === "paused";
}
