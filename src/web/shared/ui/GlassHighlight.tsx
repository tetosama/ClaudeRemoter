// Hover/focus lens for list rows: a small glass pill that fades in behind a [data-glass-option] parent.
import { useEffect, useRef, useState } from "react";
import { useGlass } from "./glass";

// Render the lens; the glass itself mounts only once the row is first hovered, pressed or focused.
export function GlassHighlight() {
  const ref = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(false);
  const material = useGlass<HTMLSpanElement>("selection");
  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host || ready) return;
    const activate = () => setReady(true);
    // Long lists need a lens only for rows the user actually interacts with.
    host.addEventListener("pointerenter", activate);
    host.addEventListener("pointerdown", activate);
    host.addEventListener("focusin", activate);
    if (host.matches(":hover, :focus-within")) activate();
    return () => {
      host.removeEventListener("pointerenter", activate);
      host.removeEventListener("pointerdown", activate);
      host.removeEventListener("focusin", activate);
    };
  }, [ready]);
  return <span className="glass-highlight" aria-hidden="true" ref={ref}>
    {ready && <span className="material glass-surface" ref={material} />}
  </span>;
}
