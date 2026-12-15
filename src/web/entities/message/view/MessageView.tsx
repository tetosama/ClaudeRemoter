// Renders one chat message: user prompts as right-aligned bubbles, Claude's replies beside the logo.
import { memo, useState } from "react";
import { Brain, Check, ChevronDown, CircleAlert, Copy, GitFork, Layers, Wrench } from "lucide-react";
import { Markdown } from "@/shared/ui/Markdown";
import { Fold } from "@/shared/ui/Fold";
import { copyText } from "@/shared/lib/clipboard";
import { Logo } from "@/shared/ui/Logo";
import { useGlass } from "@/shared/ui/glass";
import { pretty } from "@/shared/lib/format";
import type { ContentBlockDto, MessageDto } from "@shared/protocol";
import { parseTaskNotices } from "../model/notice";

// Render one message with every content block and its hover actions (copy, fork).
// Memoized: the chat re-renders on every keystroke and streamed token, and a long
// transcript must not re-parse its markdown each time. Pass a stable `onFork`.
export const MessageView = memo(function MessageView({ message, onFork }: {
  message: MessageDto; onFork?: (messageId: string) => void;
}) {
  const bubbleGlass = useGlass<HTMLDivElement>("card");
  const text = message.blocks.filter((block) => block.type === "text").map((block) => block.text || "").join("\n\n");
  const actions = <div className="message-actions">
    {text && <CopyButton value={text} />}
    {onFork && <button className="btn ghost sm fork-button" onClick={() => onFork(message.id)} title="Fork from here"><GitFork size={14} />Fork</button>}
  </div>;
  const notices = message.role === "user" && message.blocks.every((block) => block.type === "text") ? parseTaskNotices(text) : null;
  // Claude Code telling Claude a background task ended: a status line, not something the reader typed.
  if (notices) {
    return <article className="message notice">{notices.map((notice, index) => <p key={index} title={notice.summary}>
      <Layers size={13} /><span>Background task {notice.status === "killed" ? "stopped" : notice.status}</span>
      {notice.summary && <em>{notice.summary}</em>}
    </p>)}</article>;
  }
  if (message.role === "user") {
    const toolResults = message.blocks.filter((block) => block.type !== "text");
    return <article className="message user">
      {toolResults.map((block, index) => <Block key={`${block.type}-${index}`} block={block} />)}
      {text && <div className="bubble glass-surface" ref={bubbleGlass}>{text}</div>}
      {actions}
    </article>;
  }
  return <article className="message assistant">
    <div className="avatar"><Logo size={24} /></div>
    <div className="message-body">
      {message.blocks.map((block, index) => <Block key={`${block.type}-${index}`} block={block} />)}
      {actions}
    </div>
  </article>;
});

// Copy the given text and briefly confirm it.
function CopyButton({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    if (!await copyText(value)) return;
    setDone(true); window.setTimeout(() => setDone(false), 1400);
  };
  return <button className={`btn ghost icon sm ${done ? "copied" : ""}`} onClick={copy} aria-label="Copy" title="Copy">
    {done ? <Check size={14} /> : <Copy size={14} />}
  </button>;
}

// Render a single content block, choosing the presentation by its type.
function Block({ block }: { block: ContentBlockDto }) {
  if (block.type === "text") return <Markdown text={block.text || ""} />;
  if (block.type === "thinking") return <Fold className="thinking"
    summary={<><span className="chip-icon accent"><Brain size={13} /></span>Thinking<ChevronDown size={14} className="chev" /></>}>
    {() => <div className="thinking-body">{block.text}</div>}
  </Fold>;
  if (block.type === "tool_use") return <Fold className="tool-card"
    summary={<><span className="chip-icon"><Wrench size={12} /></span><span className="tool-name">{block.toolName}</span><em>called</em><ChevronDown size={14} className="chev" /></>}>
    {() => <pre>{pretty(block.input)}</pre>}
  </Fold>;
  if (block.type === "tool_result") return <Fold className={`tool-card result ${block.isError ? "failed" : ""}`}
    summary={<><span className="chip-icon">{block.isError ? <CircleAlert size={12} /> : <Check size={12} />}</span>Tool result<em>{block.isError ? "Error" : "Done"}</em><ChevronDown size={14} className="chev" /></>}>
    {() => <pre>{pretty(block.result)}</pre>}
  </Fold>;
  if (block.type === "image") return <p className="faint">[Image]</p>;
  return block.text ? <pre>{block.text}</pre> : null;
}
