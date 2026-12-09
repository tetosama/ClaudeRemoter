// Renders a finished turn's intermediate work (thinking, tool calls, results) folded behind one summary line.
import type { ReactNode } from "react";
import { describeProcess, type ProcessStats } from "../model/turns";

// Show a collapsed "Worked" row that expands to the turn's intermediate messages.
export function ProcessView({ stats, children }: { stats: ProcessStats; children: ReactNode }) {
  return <details className="turn-process">
    <summary><span className="turn-process-chevron" aria-hidden="true">›</span>Worked<em>{describeProcess(stats)}</em></summary>
    <div className="turn-process-body">{children}</div>
  </details>;
}
