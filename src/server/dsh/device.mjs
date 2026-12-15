// Installed on the DSH machine. No network, account credentials, filesystem paths
// or launch token are required by the transcript reader.
import { createHash } from "node:crypto";

export const apiMajor = 2;
const text = v => typeof v === "string" ? v : "";
const parts = value => Array.isArray(value) ? value : [];
const token = id => createHash("sha256").update(String(id)).digest("hex").slice(0, 32);
const asText = content => typeof content === "string" ? content :
  parts(content).filter(b => b?.type === "text").map(b => text(b.text)).join("\n");
const limit = (s, n) => s.length > n ? s.slice(0, n) + "…" : s;
const commandTools = /^(?:bash|shell|command|exec|exec_command|run_command|run_shell_command|terminal|powershell)$/i;
function selectedArgs(value, clean) {
  let args = value;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return {}; }
  }
  const safe = {};
  // Never include environment, content of writes, raw request bodies or opaque metadata.
  for (const k of ["command", "cmd", "description", "pattern", "path", "file_path", "query", "timeout", "offset", "limit"]) {
    const x = args?.[k];
    if (typeof x === "string") safe[k] = limit(clean(x), 1536);
    if (typeof x === "number" && Number.isFinite(x)) safe[k] = x;
  }
  return safe;
}
function duration(stream) {
  const elapsed = parts(stream).filter(x => x?.type === "reasoning-chunks")
    .reduce((sum,r) => sum + parts(r.dt).reduce((n,d) => n + (Number.isSafeInteger(d) && d >= 0 ? d : 0), 0), 0);
  return elapsed > 0 ? elapsed : undefined;
}

// Only pass token counts from this response. Provider metadata and stream chunks stay local.
function replyUsage(data) {
  const usage = data.usage ?? parts(data.stream).findLast(chunk => chunk?.type === "usage")?.usage;
  if (!usage) return;
  const {inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens} = usage;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (![inputTokens, outputTokens, cacheReadTokens ?? 0, cacheWriteTokens ?? 0].every(count)) return;
  const known = inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const total = totalTokens ?? known + outputTokens;
  if (!count(total) || total < known + outputTokens) return;
  return {inputTokens:total - outputTokens, outputTokens,
    ...(cacheReadTokens != null && {cacheReadTokens}), ...(cacheWriteTokens != null && {cacheWriteTokens})};
}

// Only use the committed ChatOCV DeepSeek display blocks shown by Harness.
// Attempt frames have no model source. Never use them to reconstruct Thinking.
function displayThinking(message, clean) {
  const source = message.source;
  if (message.role !== "assistant" || source?.kind !== "model" || source.provider !== "chatocv" ||
      !/^deepseek(?:[-./]|$)/i.test(text(source.model))) return "";
  const visible = [];
  for (const block of parts(message.content)) {
    if (block?.type !== "reasoning" || block.hidden || block.private || block.redacted) continue;
    // Match Harness's ReasoningRow and omit incomplete or repeated signature envelopes.
    const value = text(block.text).replace(/<signature>[\s\S]*?(?:<\/signature>|$)/gi, "").trim();
    if (value && !"<signature>".startsWith(value.toLowerCase())) visible.push(value);
  }
  return visible.length ? clean(visible.join("\n\n")) : "";
}

// Pages, live commits and expanded detail all use this same projection.
export function project(event, clean) {
  const d = event.data ?? {}, msg = d.message ?? {}, blocks = [];
  let role = "assistant";
  switch (event.type) {
    case "user/message": {
      if (d.source?.kind !== "user") return;
      role = "user";
      const files = parts(d.content).filter(b => ["file", "image"].includes(b?.type) && b.attachment)
        .map(b => "📎 " + String(b.attachment.name ?? b.attachment.fileName ?? b.type).split(/[\\/]/).at(-1));
      const value = [asText(d.content), ...files].filter(Boolean).join("\n");
      if (value) blocks.push({type:"text", text:clean(value)});
      break;
    }
    case "assistant/message": {
      const content = parts(msg.content);
      // A tool-call content block is the model proposal. Only the Host's tool/call
      // records an invocation. Never render both as independent executions.
      if (content.some(b => b?.type === "reasoning") || parts(d.stream).some(x => x?.type === "reasoning-chunks")) {
        blocks.push({type:"thinking", durationMs:duration(d.stream), text:displayThinking(msg, clean), status:"done"});
      }
      const value = asText(content);
      if (value) blocks.push({type:"text", text:clean(value)});
      break;
    }
    case "tool/call": {
      if (!d.callId) return;
      const name = limit(clean(text(d.name)), 96);
      const input = selectedArgs(d.arguments, clean);
      blocks.push({type:"tool_use", toolUseId:token(d.callId), toolName:name, input,
        command:commandTools.test(name) ? input.command ?? input.cmd : undefined});
      break;
    }
    case "tool/result": {
      const id = msg.toolCallId ?? msg.callId ?? d.callId;
      if (!id) return;
      const code = msg.exitCode ?? d.exitCode;
      blocks.push({type:"tool_result", toolUseId:token(id), isError:msg.isError === true,
        result:clean(asText(msg.content)), exitCode:Number.isSafeInteger(code) ? code : undefined});
      break;
    }
    default: return;
  }
  if (!blocks.length) return;
  const usage = event.type === "assistant/message" ? replyUsage(d) : undefined;
  return {id:"m-" + event.seq, role, blocks, ...(usage && {usage})};
}

// Split after redaction, never in the middle of a UTF-16 surrogate. Detail pages
// re-read the durable Host record, so a disconnected client owns no server cache.
export function pageOf(events, hasMore, clean, cursor) {
  const items = [];
  let before, bytes = 0;
  for (let i = events.length-1; i >= 0; i--) {
    const event = events[i], item = project(event, clean);
    if (item) {
      for (const b of item.blocks) {
        const key = b.type === "tool_result" ? "result" : "text";
        if (b[key]?.length > 8192) {
          const cut = /[\uD800-\uDBFF]/.test(b[key][8191]) ? 8191 : 8192;
          b[key] = b[key].slice(0, cut);
          b.more = cursor(event.seq);
        }
      }
      const size = Buffer.byteLength(JSON.stringify(item));
      if (bytes + size > 80000 && items.length) { hasMore = true; break; }
      items.unshift(item); bytes += size;
    }
    before = event.seq;
  }
  return {items, older_cursor:hasMore && before != null ? cursor(before) : null};
}

export async function detail(port, session, seq, offset, clean) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error("offset");
  const page = await port.page(session, {maxMessages:1, beforeSeq:seq+1});
  const event = page.events.find(e => e.seq === seq);
  const blocks = event && project(event, clean)?.blocks;
  if (!blocks) throw Error("unavailable");
  // One event cursor can represent both Thinking and the reply. Keep the original
  // top-level detail for the reply, with a distinct slice for long Thinking.
  const body = blocks.find(b => b.type === "text" || b.type === "tool_result");
  const thinking = blocks.find(b => b.type === "thinking")?.text;
  function slice(value) {
    let end = Math.min(offset + 8192, value.length);
    if (/[\uD800-\uDBFF]/.test(value.charAt(end-1))) --end;
    return {part:value.slice(offset,end), more:end < value.length};
  }
  if (!body && !thinking) throw Error("unavailable");
  return {...slice(body?.result ?? body?.text ?? ""), ...(thinking?.length > 8192 && {thinking:slice(thinking)})};
}

class Attempt {
  constructor(open, redactor) {
    this.id = open.attemptId;
    this.index = open.nextIndex ?? 0;
    this.filter = redactor();
    this.value = "";
    for (const r of parts(open.stream)) {
      if (r.type === "text-chunks") for (const t of parts(r.texts)) this.accept({type:"text-delta",text:t});
      if (r.type === "reasoning-chunks") this.thinking = true;
      if (r.type === "chunk") this.accept(r.chunk);
    }
  }
  accept(chunk) {
    if (chunk?.type === "reasoning-delta") this.thinking = true;
    if (chunk?.type === "text-delta" && this.value.length < 8192)
      this.value += this.filter.push(text(chunk.text)).slice(0,8192-this.value.length);
  }
  row() {
    const blocks = [];
    if (this.thinking) blocks.push({type:"thinking",status:"running",text:""});
    if (this.value) blocks.push({type:"text",text:this.value});
    return blocks.length ? {id:"live",role:"assistant",blocks} : null;
  }
}

// The lifetime belongs to a single authenticated subscriber. Broken sequence
// invariants require a fresh snapshot. No requests are submitted by this reader.
export async function follow({port, session, signal, clean, redactor, cursor, publish}) {
  const frames = port.follow(session, signal)[Symbol.asyncIterator]();
  const {value:open} = await frames.next();
  if (open?.type !== "snapshot" || signal.aborted) throw Error("baseline");
  const baseline = open.assistantStream;
  let seq = open.cursor, rev = baseline?.revision ?? 0;
  let attempt = baseline?.activeAttempt ? new Attempt(baseline.activeAttempt, redactor) : null;
  const snapshot = pageOf(open.records.map(r => r.event), open.hasMore, clean, cursor);
  const turn = open.records.findLast(r => r.event.type === "turn/start" || r.event.type === "turn/end")?.event;
  if (turn?.type === "turn/start" && Number.isSafeInteger(turn.data?.turn)) snapshot.turn = String(turn.data.turn);
  const initial = attempt?.row();
  if (initial) snapshot.items.push(initial);
  let scheduled;
  function clear() { clearTimeout(scheduled); scheduled = undefined; }
  function update(live, item) {
    clear();
    if (!signal.aborted) publish("timeline/patch", {live, item});
  }
  async function pump() {
    try {
      while (!signal.aborted) {
        const next = await frames.next();
        if (next.done) break;
        const packet = next.value;
        if (packet.type === "event") {
          const e = packet.event;
          if (e.seq <= seq) continue;
          if (e.seq !== seq + 1) break;
          seq = e.seq;
          const retiring = attempt && ["assistant/message","assistant/attempt","turn/end"].includes(e.type);
          if (retiring) attempt = null;
          const item = pageOf([e], false, clean, cursor).items[0];
          if (item || retiring) update(attempt?.row() ?? null, item);
          if (e.type === "turn/end" || e.type === "turn/start" || e.type === "step/end" ||
              e.type === "model/selection" || e.type === "permission/preset") {
            publish("session/changed", {event:e.type});
          }
        } else if (packet.type === "assistant-stream") {
          const f = packet.frame;
          if (f.revision <= rev) continue;
          if (f.revision !== ++rev) break;
          if (f.type === "start") {
            attempt = new Attempt(f, redactor);
          } else if (attempt && attempt.id === f.attemptId) {
            if (f.index !== attempt.index) break;
            if (f.type === "end") { attempt = null; update(null); }
            else {
              attempt.index++;
              attempt.accept(f.chunk);
              scheduled ??= setTimeout(() => update(attempt?.row() ?? null), 70);
            }
          }
        }
      }
    } finally {
      clear();
      if (!signal.aborted) publish("timeline/reset", {});
      await frames.return?.();
    }
  }
  return {snapshot, pump};
}

// Mounted by the owner's Host. transport is authenticated before dispatch.
// Only these verbs may reach the injected Host facet, never arbitrary RPC.
const methods = new Set([
  "device/info","sessions/watch","session/follow","session/history","session/detail",
  "session/describe","session/create","session/prompt","session/cancel","session/preset",
  "session/model","session/answer","session/manage","session/upload","session/kill",
  "session/fork","approval/respond","watch/close","request/lookup"
]);
export function request(input) {
  if (input?.jsonrpc !== "2.0" || !methods.has(input.method) ||
      typeof input.id !== "string" || !/^[a-zA-Z0-9_-]{12,128}$/.test(input.id) ||
      !input.params || typeof input.params !== "object" || Array.isArray(input.params)) return;
  return {type:input.method,id:input.id,body:input.params};
}
export function response(reply) {
  const {type, id, body, ...rest} = reply;
  if (type === "ack") return {jsonrpc:"2.0", id, result:body};
  if (type === "error") return {jsonrpc:"2.0", id, error:{code:-32000, message:body.code, data:body}};
  return {jsonrpc:"2.0", method:type, params:{...rest, data:body}};
}
