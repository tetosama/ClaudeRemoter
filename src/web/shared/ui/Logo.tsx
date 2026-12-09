// Gradient brand mark used in the sidebar, login card, splash and assistant avatar.
import { useId } from "react";

// Draw the rounded gradient tile with the brand stroke; `animated` draws the stroke in.
export function Logo({ size = 28, animated = false }: { size?: number; animated?: boolean }) {
  const id = `lg${useId().replace(/:/g, "")}`;
  return (
    <svg className={`logo ${animated ? "animated" : ""}`} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--glow-a)" />
          <stop offset="1" stopColor="var(--glow-b)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${id})`} />
      <path className="stroke" d="M21.6 11.4A7.4 7.4 0 1 0 21.6 20.6"
        fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}
