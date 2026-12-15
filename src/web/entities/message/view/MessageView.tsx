// Renders one chat message: user prompts as right-aligned bubbles, Claude's replies beside the logo.
import { createContext, useContext, memo, useState } from "react";
import { Brain, Check, ChevronDown, CircleAlert, Copy, Database, GitFork, Layers, Wrench } from "lucide-react";
import { Markdown } from "@/shared/ui/Markdown";
import { Fold } from "@/shared/ui/Fold";
import { copyText } from "@/shared/lib/clipboard";
import { Logo } from "@/shared/ui/Logo";
import { useGlass } from "@/shared/ui/glass";
import { pretty } from "@/shared/lib/format";
import type { ContentBlockDto, MessageDto, MessageUsage } from "@shared/protocol";
import { parseTaskNotices } from "../model/notice";

function ReplyTokens({ usage, zh }: { usage: MessageUsage; zh: boolean }) {
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usage;
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!count(inputTokens) || !count(outputTokens)) return null;
  const total = inputTokens + outputTokens;
  if (!count(total) || !total) return null;
  const format = (n: number) => n.toLocaleString(zh ? "zh-CN" : "en-US");
  const details = [
    (zh ? "输入 " : "Input ") + format(inputTokens),
    (zh ? "输出 " : "Output ") + format(outputTokens),
  ];
  if (cacheReadTokens && count(cacheReadTokens)) details.push((zh ? "缓存读取 " : "Cache read ") + format(cacheReadTokens));
  if (cacheWriteTokens && count(cacheWriteTokens)) details.push((zh ? "缓存写入 " : "Cache write ") + format(cacheWriteTokens));
  const label = format(total) + " tok";
  return <span className="reply-tokens" title={details.join(" · ")} aria-label={[label, ...details].join(", ")}>
    <Database size={13} aria-hidden />{label}
  </span>;
}

// Render one message with every content block and its hover actions (copy, fork).
// Memoized: the chat re-renders on every keystroke and streamed token, and a long
// transcript must not re-parse its markdown each time. Pass a stable `onFork`.
export const MessageView = memo(function MessageView({ message, onFork, zh = false }: {
  message: MessageDto; zh?: boolean; onFork?: (messageId: string) => void;
}) {
  const bubbleGlass = useGlass<HTMLDivElement>("card");
  const text = message.blocks.filter((block) => block.type === "text").map((block) => block.text || "").join("\n\n");
  const step = message.blocks.length > 0 && message.blocks.every(block =>
    block.type === "thinking" || block.type === "tool_use" || block.type === "tool_result");
  const actions = <div className="message-actions">
    {text && <CopyButton value={text} />}
    {onFork && <button className="btn ghost sm fork-button" onClick={() => onFork(message.id)} title="Fork from here"><GitFork size={14} />Fork</button>}
    {message.role === "assistant" && message.usage && <ReplyTokens usage={message.usage} zh={zh} />}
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
    return <article className="message user" data-step={step || undefined}>
      {toolResults.map((block, index) => <Block key={`${block.type}-${index}`} block={block} />)}
      {text && <div className="bubble glass-surface" ref={bubbleGlass}>{message.blocks[0]?.more ? <PagedText block={message.blocks[0]} initial={text}/> : text}</div>}
      {actions}
    </article>;
  }
  return <article className="message assistant" data-step={step || undefined}>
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

export const DetailReader = createContext<((action:string, args:Record<string,unknown>) => Promise<object>) | undefined>(undefined);

function PagedText({block, initial, markdown}: {block:ContentBlockDto; initial:string; markdown?:boolean}) {
  const read = useContext(DetailReader);
  const [extra,setExtra] = useState("");
  const [status,setStatus] = useState<"idle"|"busy"|"done"|"error">("idle");
  const value = initial + extra;
  async function load() {
    if (!read || !block.more || status === "busy") return;
    setStatus("busy");
    try {
      type Slice = {part:string; more:boolean};
      const page = await read("detail",{cursor:block.more,offset:value.length}) as Slice & {thinking?:Slice};
      const result = block.type === "thinking" ? page.thinking : page;
      if (!result) throw Error("Missing detail");
      setExtra(extra + result.part);
      setStatus(result.more ? "idle" : "done");
    } catch { setStatus("error"); }
  }
  return <>{markdown ? <Markdown text={value}/> : block.type === "thinking" ? value : <pre>{value}</pre>}
    {read && block.more && status !== "done" && <button className="btn ghost sm" disabled={status==="busy"} onClick={load}>
      {status==="busy"?"…":status==="error"?"Retry":"Show more"}</button>}</>;
}

// Render a single content block, choosing the presentation by its type.
function Block({ block }: { block: ContentBlockDto }) {
  if (block.type === "text") return <PagedText key={block.more} block={block} initial={block.text || ""} markdown />;
  if (block.type === "thinking") {
    const label = <><span className="chip-icon accent"><Brain size={13} /></span>Thinking{
      block.durationMs ? " · " + (block.durationMs/1000).toFixed(1) + "s" : block.status === "running" ? "…" : ""
    }</>;
    const thinking = block.text;
    if (!thinking?.trim()) return <div className="thinking"><span className="thinking-status">{label}</span></div>;
    return <Fold className="thinking" summary={<>{label}<ChevronDown size={14} className="chev" /></>}>
      {() => <div className="thinking-body"><PagedText key={block.more} block={block} initial={thinking} /></div>}
    </Fold>;
  }
  if (block.type === "tool_use") return <Fold className="tool-card" initiallyOpen={!!block.command}
    summary={<>
      <span className="chip-icon"><Wrench size={12} /></span>
      <span className="tool-name">{block.command ? "Command" : block.toolName}</span>
      <em>{block.status === "missing" ? "No result" : block.status ?? "called"}</em>
      <ChevronDown size={14} className="chev" />
    </>}>
    {() => <pre>{block.command ?? pretty(block.input)}</pre>}
  </Fold>;
  if (block.type === "tool_result") return <Fold className={`tool-card result ${block.isError ? "failed" : ""}`}
    summary={<><span className="chip-icon">{block.isError ? <CircleAlert size={12} /> : <Check size={12} />}</span>Tool result{block.toolName && <span className="tool-name">{block.toolName}</span>}{block.exitCode !== undefined ? " · exit " + block.exitCode : ""}<em>{block.isError ? "Error" : "Done"}</em><ChevronDown size={14} className="chev" /></>}>
    {() => <PagedText key={block.more} block={block} initial={typeof block.result === "string" ? block.result : pretty(block.result)} />}
  </Fold>;
  if (block.type === "image") return <p className="faint">[Image]</p>;
  return block.text ? <pre>{block.text}</pre> : null;
}
