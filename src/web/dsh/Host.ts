import {dshClient} from "./api";
import type { Adapter, Snapshot } from "../embed/contract";

export type Workspace = { workspace_id: string; label: string; model_ids: string[]; can_create: boolean };
export type Row = { pinned?: boolean; starred?: boolean; session_id: string; workspace_id: string; model_id: string; state: string; title: string; revision: number; turn_id: string | null };
type Item = import("@shared/protocol").MessageDto;
type Approval = { approval_id: string; turn_id: string; action_digest: string; tool_label: string; safe_summary: string; expires_at: number };
type Stream = { stream_id: string; seq: number };
type Body = {
  status: string; machine?: { name:string }; code?: string; label: string; capabilities: string[]; workspaces: Workspace[];
  sessions: Row[]; session_id: string; items: Item[]; pending_approvals: Approval[]; older_cursor?: string;
  revision: number; reply?: Frame;
} & Stream;
type Frame = { type: string; id: string; epoch: number; code: string; session_id: string; revision: number;
  body: Body & Row & Item & Approval & { offset: number } } & Stream;
type Pending = { resolve: (b: Body) => void; reject: (error: Error) => void; timer: number };
const empty = (): Snapshot => ({
  id:"", title:"", workspace:"", model:"", state:"idle", busy:false, stopping:false, connection:"offline",
  hasMore:false, loadingOlder:false, messages:[], capabilities:{send:false,stop:false,decide:false},
});

// One subscription pair per tab. Reconnects read authoritative snapshots.
// No mutating message is reissued, even when the connection drops after send.
export class Host implements Adapter {
  private ws?: WebSocket;
  private epoch = 0;
  private pending = new Map<string, Pending>();
  private listeners = new Set<() => void>();
  private list?: Stream;
  private transcript?: Stream;
  private revision = 0;
  private older?: string;
  private items: Item[] = [];
  private approvals: Approval[] = [];
  private grants: string[] = [];
  private changes = 0;
  private busy = false;
  private loading = false;
  private snapshot = empty();
  private generation = 0;
  private approvalTimer?: number;
  private outstanding = new Set<string>();
  private stopped = false;
  private reconnectTimer?: number;
  private attempts = 0;

  status: "connecting"|"confirm"|"ready"|"offline"|"denied" = "connecting";
  code = "";
  error = "";
  rows: Row[] = [];
  spaces: Workspace[] = [];
  active = "";
  machine = "";
  manage = (row:Row, action:string, title?:string) => {
    if (!this.grants.includes("create") || !this.rows.includes(row)) return;
    void this.change("session/manage", {session_id:row.session_id, expected_revision:row.revision, action, title}).catch(this.fail);
  };
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snapshot;

  private publish() {
    const row = this.rows.find(r => r.session_id === this.active);
    const a = this.approvals[0];
    const synced = this.status === "ready" && this.transcript && row && row.revision === this.revision;
    const space = this.spaces.find(w => w.workspace_id === row?.workspace_id);
    this.snapshot = {
      id:this.active, title:row?.title || this.active, workspace:space?.label ?? "", model:row?.model_id || "",
      state:row?.state ?? "idle", busy:this.busy, stopping:row?.state === "stopping",
      connection:synced ? "online" : this.status === "ready" ? "syncing" : "offline",
      capabilities:{send:this.grants.includes("prompt"),stop:!!row?.turn_id && this.grants.includes("abort"),decide:this.grants.includes("decide")},
      hasMore:!!this.older, loadingOlder:this.loading,
      dsh:{ revision:this.revision, changes:this.changes, grants:this.grants },
      messages:[...this.items],
      approval:a && { id:a.approval_id, digest:a.action_digest, summary:a.safe_summary, tool:a.tool_label,
        expiresAt:a.expires_at, state:a.expires_at <= Date.now() ? "expired" : "pending" },
    };
    clearTimeout(this.approvalTimer);
    if (a && a.expires_at > Date.now()) this.approvalTimer = window.setTimeout(() => this.publish(), a.expires_at - Date.now()+10);
    for (const listener of this.listeners) listener();
  }

  connect = () => {
    this.stopped = false;
    clearTimeout(this.reconnectTimer);
    this.status = "connecting";
    this.ws?.close();
    this.code = "";
    const ws = this.ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/api/dsh/v2");
    this.publish();
    ws.onmessage = event => {
      if (this.ws !== ws) return;
      const data = JSON.parse(event.data);
      let packet: Frame;
      try { packet = (data.type?.startsWith("local.") ? data : dshClient.parse(data)) as Frame; }
      catch { this.error = "unsupported_api"; ws.close(); return; }
      switch (packet.type) {
        case "local.confirm": this.status = "confirm"; this.code = packet.code; this.publish(); break;
        case "local.denied": this.status = "denied"; this.publish(); break;
        case "local.ready":
          this.epoch = packet.epoch;
          void this.sync().catch(() => ws.close());
          break;
        case "ack": case "error": {
          const request = this.pending.get(packet.id);
          if (!request) return;
          clearTimeout(request.timer);
          this.pending.delete(packet.id);
          this.outstanding.delete(packet.id);
          if (packet.type === "ack") request.resolve(packet.body);
          else request.reject(Error(packet.body.code || "outcome_unknown"));
          break;
        }
        default: this.event(packet);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.disconnect();
      if (!this.stopped && this.status !== "denied" && this.attempts++ < 2)
        this.reconnectTimer = window.setTimeout(this.connect, 1500);
    };
  };

  private disconnect() {
    for (const r of this.pending.values()) { clearTimeout(r.timer); r.reject(Error("offline")); }
    this.pending.clear();
    this.generation++;
    this.rows = []; this.spaces = []; this.items = []; this.approvals = [];
    this.list = this.transcript = undefined;
    this.active = "";
    this.machine = ""; this.grants = [];
    if (this.status !== "denied") this.status = "offline";
    this.publish();
  }

  close = () => {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = undefined;
    this.disconnect();
  };

  private call(type: string, body: object = {}, write = false): Promise<Body> {
    const id = crypto.randomUUID();
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.reject(Error("offline"));
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(Error("outcome_unknown"));
        if (write) ws.close();
      }, 35000);
      this.pending.set(id, {resolve,reject,timer});
      if (write) this.outstanding.add(id);
      ws.send(JSON.stringify(dshClient.request(type,write ? {...body, expected_epoch:this.epoch, expires_at:Date.now()+29500} : body,id)));
    });
  }

  private async sync() {
    const registry = await this.call("device/info");
    if ((registry as Body & {dsh?:number}).dsh !== 2) throw Error("unsupported_api");
    const snapshot = await this.call("sessions/watch");
    this.list = snapshot; this.rows = snapshot.sessions;
    this.machine = registry.machine?.name || registry.label;
    this.spaces = registry.workspaces; this.grants = registry.capabilities;
    this.status = "ready"; this.attempts = 0;
    for (const id of this.outstanding) {
      const result = await this.call("request/lookup", {id}).catch(() => null);
      if (result?.reply?.type !== "ack") this.error = "outcome_unknown";
      this.outstanding.delete(id);
    }
    const id = location.hash.slice(1);
    const row = this.rows.find(r => r.session_id === id) || this.rows[0];
    if (row) await this.open(row.session_id);
    this.publish();
  }

  open = async (id: string) => {
    if (!this.rows.some(r => r.session_id === id)) return;
    const generation = ++this.generation;
    if (this.transcript) void this.call("watch/close", {stream_id:this.transcript.stream_id}).catch(() => {});
    this.transcript = undefined;
    this.items = []; this.approvals = []; this.older = undefined;
    this.active = id;
    history.replaceState(null, "", "#" + id);
    this.publish();
    try {
      const body = await this.call("session/follow", {session_id:id});
      if (generation !== this.generation) {
        void this.call("watch/close", {stream_id:body.stream_id}).catch(() => {});
        return;
      }
      this.transcript = body; this.revision = body.revision; this.items = body.items;
      this.older = body.older_cursor; this.approvals = body.pending_approvals;
      this.changes++; this.publish();
    } catch { if (generation === this.generation) this.ws?.close(); }
  };

  private event(packet: Frame) {
    const roster = packet.stream_id === this.list?.stream_id;
    const stream = roster ? this.list : this.transcript;
    if (!stream || packet.stream_id !== stream.stream_id || packet.seq <= stream.seq) return;
    if (packet.seq !== stream.seq + 1) { this.ws?.close(); return; }
    stream.seq = packet.seq;
    const body = packet.body;
    if (roster) {
      if (packet.type === "sessions/put") this.rows = [body, ...this.rows.filter(r => r.session_id !== body.session_id)];
      else if (packet.type === "sessions/remove") {
        this.rows = this.rows.filter(r => r.session_id !== packet.session_id);
        if (this.active === packet.session_id) {
          this.active = ""; this.items = []; this.approvals = []; this.transcript = undefined;
          this.generation++; history.replaceState(null, "", location.pathname);
          if (this.rows.length) void this.open(this.rows[0].session_id);
        }
      } else if (packet.type === "folders/changed" || packet.type === "access/changed") {
        void this.sync().catch(() => this.ws?.close());
      } else { this.ws?.close(); return; }
    } else {
      if (packet.session_id !== this.active) return;
      this.revision = packet.revision;
      switch (packet.type) {
        case "timeline/patch": this.items = dshClient.patch(this.items,body as {item?:Item;live?:Item|null}); break;
        case "timeline/reset": void this.open(this.active); break;
        case "approval/request": this.approvals.push(body); break;
        case "approval/settled": this.approvals = this.approvals.filter(a => a.approval_id !== body.approval_id); break;
        case "session/changed": if ((body as {event?:string}).event === "turn/end") this.approvals = []; this.changes++; break;
      }
    }
    this.publish();
  }

  loadOlder = () => {
    if (!this.older || this.loading) return;
    const gen = this.generation;
    this.loading = true; this.publish();
    void this.call("session/history",{session_id:this.active,before:this.older}).then(b => {
      if (gen !== this.generation) return;
      this.older = b.older_cursor;
      this.items = [...b.items.filter(old => !this.items.some(i => i.id === old.id)), ...this.items];
    }).catch(this.fail).finally(() => { this.loading = false; this.publish(); });
  };
  private fail = (e: Error) => { this.error = e.message; this.publish(); };
  private async change(type: string, args: object) {
    if (this.busy || this.status !== "ready") throw Error("offline");
    this.busy = true; this.error = ""; this.publish();
    try {
      const b = await this.call(type, args, true);
      if (b.session_id && ["session/create","session/fork"].includes(type)) {
        this.busy = false;
        await this.open(b.session_id);
      }
      return b;
    } finally { this.busy = false; this.publish(); }
  }
  create = (workspace_id: string, model_id: string) => this.change("session/create",{workspace_id,model_id}).catch(this.fail);
  native = (action: string, args: Record<string, unknown>) => {
    if (this.snapshot.connection !== "online") return Promise.reject(Error("offline"));
    const input = {...args, session_id:this.active, expected_revision:this.revision};
    if (action === "describe" || action === "upload" || action === "detail") return this.call("session/"+action, input);
    return this.change(action === "send" ? "session/prompt" : "session/"+action, input);
  };
  send = (text: string) => {
    if (!text.trim() || this.busy || new TextEncoder().encode(text).length > 32768) return false;
    void this.native("send", {text}).catch(this.fail);
    return true;
  };
  interrupt = () => {
    const row = this.rows.find(r => r.session_id === this.active);
    if (row?.turn_id) void this.change("session/cancel",{session_id:this.active,turn_id:row.turn_id,expected_revision:this.revision}).catch(this.fail);
  };
  decide = (id: string, decision: "allow_once"|"deny") => {
    const a = this.approvals.find(a => a.approval_id === id);
    if (a && a.expires_at > Date.now()) void this.change("approval/respond",{
      session_id:this.active,approval_id:id,turn_id:a.turn_id,action_digest:a.action_digest,expected_revision:this.revision,decision,
    }).catch(this.fail);
  };
}
