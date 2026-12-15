import { useEffect, useState, useSyncExternalStore } from "react";
import { Monitor, MoreHorizontal, Pin, Star, LogOut, PanelLeft, SquarePen } from "lucide-react";
import { Embedded } from "../embed";
import { api } from "../shared/api/client";
import { Logo } from "../shared/ui/Logo";
import { Host, type Row } from "./Host";
import "./workspace.css";

export function DshWorkspace({onLogout}: {onLogout: () => void}) {
  const [host] = useState(() => new Host());
  const snapshot = useSyncExternalStore(host.subscribe, host.getSnapshot);
  const [drawer, setDrawer] = useState(false);
  const [creating, setCreating] = useState("");
  const zh = navigator.language.startsWith("zh");
  const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  useEffect(() => { host.connect(); return host.close; }, [host]);
  const [menu, setMenu] = useState("");
  function manage(row:Row, action:string) {
    setMenu("");
    if (action === "delete" && !window.confirm(zh ? "归档这个会话？可在 Harness 恢复。" : "Archive this session? You can restore it in Harness.")) return;
    const title = action === "rename" ? window.prompt(zh ? "会话名称" : "Session title",row.title)?.trim() : undefined;
    if (action === "rename" && !title) return;
    host.manage(row,action,title);
  }
  const folder = host.spaces.find(w => w.workspace_id === creating);
  return <main className={"dsh-workbench"+(drawer ? " is-open" : "")}>
    <aside>
      <header><Logo size={24}/><strong>ClaudeRemoter</strong><span>DSH</span></header>
      {host.spaces.map(w => <section key={w.workspace_id}>
        <h3><span>{w.label} · {host.machine} <Monitor size={12} /></span>{w.can_create && <button title={zh ? "新建会话" : "New session"} disabled={snapshot.busy}
          onClick={() => setCreating(w.workspace_id)}><SquarePen size={16}/></button>}</h3>
        {host.rows.filter(row => row.workspace_id === w.workspace_id).sort((a,b) => Number(!!b.pinned)-Number(!!a.pinned)).map(row =>
          <div className="dsh-entry" key={row.session_id} onKeyDown={e => {if (e.key === "Escape") setMenu("")}}
            onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(""); }}>
          <button className="dsh-row" key={row.session_id} aria-current={host.active === row.session_id} disabled={snapshot.busy}
            onClick={() => { void host.open(row.session_id); setDrawer(false); setMenu(""); }}>
            <span>{row.pinned && <Pin size={11}/>} {row.starred && <Star size={11}/>} {row.title || row.session_id}</span><small>{row.model_id} · {row.state}</small>
          </button>
          {w.can_create && snapshot.dsh?.grants.includes("create") && <>
            <button className="dsh-more" disabled={snapshot.busy} aria-expanded={menu===row.session_id}
              aria-label={zh?"会话菜单":"Session menu"} onClick={()=>setMenu(menu===row.session_id?"":row.session_id)}><MoreHorizontal size={16}/></button>
            {menu===row.session_id && <div className="dsh-options">
              <button onClick={()=>manage(row,row.starred?"unstar":"star")}>{row.starred ? (zh?"取消星标":"Unstar") : (zh?"加星标":"Star")}</button>
              <button onClick={()=>manage(row,row.pinned?"unpin":"pin")}>{row.pinned ? (zh?"取消置顶":"Unpin") : (zh?"置顶":"Pin")}</button>
              <button onClick={()=>manage(row,"rename")}>{zh?"重命名":"Rename"}</button>
              <button disabled={!(["idle","failed"].includes(row.state))} onClick={()=>manage(row,"delete")}>{zh?"归档":"Archive"}</button>
            </div>}
          </>}
          </div>)}
      </section>)}
      <button className="dsh-logout" onClick={async () => {
        host.close(); await api("/api/auth/logout", {method:"POST"}); onLogout();
      }}><LogOut size={15}/>{zh ? "退出登录" : "Log out"}</button>
    </aside>
    <section className="dsh-main">
      <button className="dsh-drawer" aria-label={zh ? "会话" : "Sessions"} onClick={() => setDrawer(!drawer)}><PanelLeft size={18}/></button>
      {host.error && <p role="alert">{zh ? "操作未确认，请检查会话。" : "Action unconfirmed. Check the session."} ({host.error})</p>}
      {host.status === "ready" && host.active ? <div className="remoter" data-theme={theme}>
        <Embedded key={host.active} adapter={host} theme={theme} locale={navigator.language}/>
      </div> : <div className="dsh-empty" role="status">
        <Logo size={42}/>
        {host.status === "confirm" ? <>
          <h2>{zh ? "连接本机 Harness" : "Connect to Harness"}</h2>
          <p>{zh ? "在 Harness 设置的远程控制区域核对指纹并确认。" : "Compare the fingerprint and confirm in Harness settings under Remote control."}</p>
          <code>{host.code}</code>
        </> : host.status === "ready" ? <button disabled={!host.spaces.some(w => w.can_create)}
          onClick={() => setCreating(host.spaces.find(w => w.can_create)?.workspace_id || "")}>
          {host.spaces.some(w => w.can_create) ? zh ? "新建会话" : "New session" : zh ? "请在 Harness 共享工作区。" : "Share a workspace in Harness."}</button>
          : host.status === "connecting" ? <p>{zh ? "连接中…" : "Connecting…"}</p>
          : <><p>{host.status === "denied" ? zh ? "请求已拒绝或过期。" : "Request denied or expired."
            : zh ? "本机 Harness 未连接。请检查 API 2 设备服务和工作目录。" : "Local Harness is offline. Check the API 2 device installation and Harness home directory."}</p>
            <button onClick={host.connect}>{zh ? "重试" : "Retry"}</button></>}
      </div>}
    </section>
    {folder && <div className="dsh-backdrop"><form role="dialog" onSubmit={event => {
      event.preventDefault();
      const model = String(new FormData(event.currentTarget).get("model"));
      void host.create(folder.workspace_id, model);
      setCreating(""); setDrawer(false);
    }}>
      <strong>{zh ? "新建会话" : "New session"} · {folder.label}</strong>
      <select name="model" aria-label={zh ? "模型" : "Model"}>{folder.model_ids.map(m => <option key={m}>{m}</option>)}</select>
      <section><button type="button" onClick={() => setCreating("")}>{zh ? "取消" : "Cancel"}</button>
        <button disabled={!folder.model_ids.length} type="submit">{zh ? "创建" : "Create"}</button></section>
    </form></div>}
  </main>;
}
