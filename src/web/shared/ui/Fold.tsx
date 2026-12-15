// A <details> disclosure whose body is only built once the reader first opens it.
import { useState, type ReactNode } from "react";

// Folded tool calls, results and thinking can be huge and are rarely opened; rendering them
// closed still costs the full layout and DOM. Build the body on first open and keep it after,
// so closing it again stays instant and any close animation has content to play on.
export function Fold({ className, summary, children, initiallyOpen = false }: {
  className?: string; initiallyOpen?: boolean; summary: ReactNode; children: () => ReactNode;
}) {
  const [opened, setOpened] = useState(initiallyOpen);
  return <details className={className} open={initiallyOpen || undefined} onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>{summary}</summary>
    {opened && children()}
  </details>;
}
