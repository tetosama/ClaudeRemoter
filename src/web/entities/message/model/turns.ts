// Groups a transcript into turns so finished turns can fold their intermediate work away.
import type { ContentBlockDto, MessageDto } from "@shared/protocol";

// One renderable piece of the transcript: a visible message, or a folded run of intermediate work.
export type TranscriptItem =
  | { kind: "message"; key: string; message: MessageDto }
  | { kind: "process"; key: string; messages: MessageDto[]; stats: ProcessStats };

export interface ProcessStats {
  toolCalls: number;
  thinking: number;
  notes: number;
}

// A user message the person typed, as opposed to one that only carries tool results back to Claude.
export function isPrompt(message: MessageDto): boolean {
  return message.role === "user" && message.blocks.some((block) => block.type !== "tool_result");
}

// Split messages into turns and fold every completed turn down to its prompt and final answer.
// The final answer is the run of text blocks after the turn's last tool call or tool result;
// thinking, tool calls, tool results and text written between tool calls are folded.
// When `lastTurnActive` is true the last turn is still running and is left unfolded.
export function buildTranscript(messages: MessageDto[], lastTurnActive = false): TranscriptItem[] {
  const turns: MessageDto[][] = [];
  for (const message of messages) {
    if (isPrompt(message) || !turns.length) turns.push([message]);
    else turns[turns.length - 1].push(message);
  }
  const items: TranscriptItem[] = [];
  turns.forEach((turn, index) => {
    const prompt = isPrompt(turn[0]) ? turn[0] : null;
    if (prompt) items.push({ kind: "message", key: prompt.id, message: prompt });
    const rest = prompt ? turn.slice(1) : turn;
    if (lastTurnActive && index === turns.length - 1) {
      for (const message of rest) items.push({ kind: "message", key: message.id, message });
    } else {
      items.push(...foldTurn(rest));
    }
  });
  return items;
}

// Fold one turn's replies into a single process item followed by the final answer.
function foldTurn(replies: MessageDto[]): TranscriptItem[] {
  let lastToolMessage = -1;
  let lastToolBlock = -1;
  replies.forEach((message, messageIndex) => message.blocks.forEach((block, blockIndex) => {
    if (block.type === "tool_use" || block.type === "tool_result") { lastToolMessage = messageIndex; lastToolBlock = blockIndex; }
  }));
  const isFinal = (messageIndex: number, blockIndex: number, block: ContentBlockDto) =>
    block.type === "text" && (messageIndex > lastToolMessage || (messageIndex === lastToolMessage && blockIndex > lastToolBlock));

  const process: MessageDto[] = [];
  const final: MessageDto[] = [];
  replies.forEach((message, messageIndex) => {
    const kept: ContentBlockDto[] = [];
    const folded: ContentBlockDto[] = [];
    message.blocks.forEach((block, blockIndex) => (isFinal(messageIndex, blockIndex, block) ? kept : folded).push(block));
    // When a response is split, show its usage only beside the final answer.
    if (folded.length) process.push(kept.length ? { ...message, blocks: folded, usage: undefined } : message);
    if (kept.length) final.push(folded.length ? { ...message, blocks: kept } : message);
  });

  const items: TranscriptItem[] = [];
  if (process.length) items.push({ kind: "process", key: `process-${process[0].id}`, messages: process, stats: statsOf(process) });
  for (const message of final) items.push({ kind: "message", key: `final-${message.id}`, message });
  return items;
}

// Count what a folded run of work contains, for its one-line summary.
function statsOf(messages: MessageDto[]): ProcessStats {
  const stats: ProcessStats = { toolCalls: 0, thinking: 0, notes: 0 };
  for (const block of messages.flatMap((message) => message.blocks)) {
    if (block.type === "tool_use") stats.toolCalls += 1;
    else if (block.type === "thinking") stats.thinking += 1;
    else if (block.type === "text") stats.notes += 1;
  }
  return stats;
}

// Describe a folded run of work in a few words, e.g. "3 tool calls · 1 thought".
export function describeProcess(stats: ProcessStats): string {
  const parts: string[] = [];
  if (stats.toolCalls) parts.push(`${stats.toolCalls} tool call${stats.toolCalls === 1 ? "" : "s"}`);
  if (stats.thinking) parts.push(`${stats.thinking} thought${stats.thinking === 1 ? "" : "s"}`);
  if (stats.notes) parts.push(`${stats.notes} note${stats.notes === 1 ? "" : "s"}`);
  return parts.join(" · ") || "Details";
}
