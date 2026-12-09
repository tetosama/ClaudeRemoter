// Renders a finished turn's intermediate work (thinking, tool calls, results) folded behind one summary line.
import type { ReactNode } from "react";
import { ChevronRight, Sparkles } from "lucide-react";
import { describeProcess, type ProcessStats } from "../model/turns";

// Show a collapsed "Worked" row that expands to the turn's intermediate messages.
export function ProcessView({ stats, children }: { stats: ProcessStats; children: ReactNode }) {
  return <details className="turn-process">
    <summary><span className="chip-icon accent"><Sparkles size={13} /></span>Worked<em>{describeProcess(stats)}</em><ChevronRight size={14} className="turn-process-chevron" aria-hidden="true" /></summary>
    <div className="turn-process-body">{children}</div>
  </details>;
}
