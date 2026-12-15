import { useMemo, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "../app/styles.css";
import "./embed.css";
import { DetailReader } from "../entities/message/view/MessageView";
import { useDshTools } from "./DshTools";
import { Conversation } from "../widgets/chat/view/Conversation";
import { PermissionCard } from "../widgets/chat/view/InteractionCards";
import type { MessageDto } from "@shared/protocol";
import type { Options, Mounted } from "./contract";

export { dshClient } from "../dsh/api";
export const apiMajor = 2;
export function Embedded({ adapter, locale }: Options) {
  const s = useSyncExternalStore(adapter.subscribe, adapter.getSnapshot);
  const [blocked, setBlocked] = useState(false);
  const messages = useMemo((): MessageDto[] => {
    const results = new Map(s.messages.flatMap(m => m.blocks)
      .filter(b => b.type === "tool_result" && b.toolUseId).map(b => [b.toolUseId,b]));
    const tools = new Map(s.messages.flatMap(m => m.blocks)
      .filter(b => b.type === "tool_use" && b.toolUseId).map(b => [b.toolUseId,b.toolName]));
    const active = ["running","waiting_approval","stopping"].includes(s.state);
    let lastPrompt = -1;
    s.messages.forEach((m,i) => { if (m.role === "user") lastPrompt = i; });
    return s.messages.map((m,i) => ({...m,blocks:m.blocks.map(b => {
      if (b.type === "tool_result") return {...b,toolName:tools.get(b.toolUseId)};
      if (b.type !== "tool_use") return b;
      const result = results.get(b.toolUseId);
      return {...b, status:result ? (result.isError ? "error" : "done") : active && i >= lastPrompt ? "running" : "missing"};
    })}));
  }, [s.messages,s.state]);
  const zh = locale.startsWith("zh");
  const online = s.connection === "online";
  const working = ["running", "waiting_approval", "stopping"].includes(s.state);
  const canSend = online && !s.busy && s.capabilities.send && ["idle", "failed"].includes(s.state);
  const status = !online ? (s.connection === "offline" ? (zh ? "离线" : "Offline") : (zh ? "同步中" : "Syncing"))
    : s.stopping ? (zh ? "停止中" : "Stopping") : s.state === "waiting_approval" ? (zh ? "等待审批" : "Approval")
    : working ? (zh ? "运行中" : "Running") : s.state === "failed" ? (zh ? "运行失败" : "Failed")
    : s.capabilities.send ? (zh ? "就绪" : "Ready") : (zh ? "只读" : "Read only");
  const hint = !online ? (zh ? "连接并同步后可操作" : "Controls resume after sync")
    : !s.capabilities.send ? (zh ? "只读。请在 Harness 选择「添加浏览器」，然后在这里重新确认配对。" : "Read-only. Choose Add browser in Harness and confirm pairing again in this browser.")
    : (zh ? "回车发送 · Shift + 回车换行" : "Enter to send · Shift + Enter for a new line");
  const tools = useDshTools(adapter, s, zh, canSend);
  const a = s.approval;
  const expired = a && (a.state === "expired" || a.expiresAt <= Date.now());
  return <DetailReader.Provider value={adapter.native}><Conversation embedded zh={zh} id={s.id} project={[s.workspace, s.model].filter(Boolean).join(" · ")}
    title={s.title} state={s.state} badge={status} tone={online ? (working ? "success" : "") : "warning"}
    connection={online ? "open" : "closed"} messages={messages} turnActive={working} working={working}
    stopping={s.stopping} stop={adapter.interrupt} canStop={online && !s.busy && s.capabilities.stop}
    hasMore={s.hasMore && online} loadingOlder={s.loadingOlder} loadOlder={adapter.loadOlder} canSend={canSend && !tools.busy}
    attachments={tools.attachments} controls={tools.controls} hasUploads={tools.hasUploads} handleFork={tools.fork}
    send={text => { if (tools.hasUploads) return tools.submit(text); const sent = adapter.send(text); setBlocked(!sent); return sent; }}
    hint={hint} notices={<>{tools.notices}{blocked && <p role="alert" className="inline-error">{zh ? "未发送，请检查敏感信息、消息长度和连接状态。" : "Not sent. Check for secrets, length and connection."}</p>}</>}
    interaction={a && <PermissionCard key={a.id} value={{toolName:a.tool, input:null}}
      review={{
        title: a.state === "resolved" ? (zh ? "已处理" : "Resolved") : expired ? (zh ? "审批已过期" : "Expired")
          : (zh ? "请求使用工具" : "Tool request") + " · " + new Date(a.expiresAt).toLocaleTimeString(locale),
        summary: a.summary, digest:a.digest, allow:zh ? "允许一次" : "Allow once", deny:zh ? "拒绝" : "Deny",
        disabled: !online || !!expired || s.busy || !s.capabilities.decide || a.state !== "pending",
      }}
      onDecision={decision => adapter.decide(a.id, decision === "allow" ? "allow_once" : "deny")} />}
  /></DetailReader.Provider>;
}

export function mountRemoter(element: HTMLElement, options: Options): Mounted {
  const node = document.createElement("div");
  node.className = "remoter";
  node.part.add("session");
  element.append(node);
  const root = createRoot(node, { onUncaughtError: () => options.onError?.() });
  let disposed = false;
  const update: Mounted["update"] = display => {
    if (disposed) return;
    node.dataset.theme = display.theme;
    node.lang = display.locale;
    root.render(<Embedded {...options} {...display} />);
  };
  update(options);
  return { update, dispose() {
    if (disposed) return;
    disposed = true;
    root.unmount();
    node.remove();
  }};
}
