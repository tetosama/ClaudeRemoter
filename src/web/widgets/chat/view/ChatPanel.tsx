// Chat panel: transcript, live streaming, uploads, interaction cards and the message composer.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ComposerTools } from "./ComposerTools";
import { Conversation } from "./Conversation";
import { useLiveSession } from "@/features/live-session";
import { PermissionCard, QuestionCard } from "./InteractionCards";
import { TasksTray } from "./TasksTray";
import { api, messageOf } from "@/shared/api/client";
import { stateLabel } from "@/shared/lib/labels";
import { useGlass } from "@/shared/ui/glass";
import {
  CircleAlert, FileText, GitBranch, LoaderCircle, ShieldCheck, X,
} from "lucide-react";
import type {
  AppConfigDto, BackgroundTaskDto, ContentBlockDto, EffortLevel, MessageDto, PermissionMode, ProjectDto,
  QuestionDto, ServerEvent, SessionDto, SessionState, TasksChangedDto, UploadDto,
} from "@shared/protocol";

// How long streamed tokens are collected before the live reply re-renders.
const DELTA_FLUSH_MS = 50;
// How long the Stop button shows that it is stopping; the server ends a turn that will not stop within 8s.
const STOP_FEEDBACK_MS = 12_000;

// The loaded slice of saved history and where the next older page starts.
type History = { messages: MessageDto[]; hasMore: boolean; olderOffset: number };

// Pick the badge colour for a session state.
function stateTone(state: SessionState): string {
  return ({ running: "success", waiting: "warning", error: "danger", interrupted: "", idle: "", draft: "accent" } as Record<SessionState, string>)[state];
}

// Host the conversation: history, live stream, uploads, interaction cards and the composer.
export function ChatPanel({ session, project, config, onSessionUpdate, onRefreshSessions, onFork }: {
  session: SessionDto; project: ProjectDto; config: AppConfigDto;
  onSessionUpdate: (session: SessionDto) => void; onRefreshSessions: () => void; onFork: (session: SessionDto) => void;
}) {
  const [history, setHistory] = useState<History>({ messages: [], hasMore: false, olderOffset: 0 });
  const { messages, hasMore } = history;
  const historyRef = useRef(history);
  historyRef.current = history;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const [liveMessages, setLiveMessages] = useState<MessageDto[]>([]);
  const [liveDelta, setLiveDelta] = useState("");
  const [uploads, setUploads] = useState<UploadDto[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [question, setQuestion] = useState<{ interactionId: string; questions: QuestionDto[] } | null>(null);
  const [permission, setPermission] = useState<{ interactionId: string; toolName: string; input: unknown } | null>(null);
  const [tasks, setTasks] = useState<BackgroundTaskDto[]>([]);
  // Stop was pressed and the turn has not ended yet.
  const [stopping, setStopping] = useState(false);
  const panelGlass = useGlass<HTMLDivElement>("panel");
  // Whether a turn is streaming in this panel; external reloads wait for it to finish.
  const turnLiveRef = useRef(false);
  const historyTimerRef = useRef<number | undefined>(undefined);
  const listTimerRef = useRef<number | undefined>(undefined);
  // Streamed tokens arrive dozens of times a second; collect them and render at most every
  // DELTA_FLUSH_MS so a long reply is not re-parsed as markdown once per token.
  const deltaBufferRef = useRef("");
  const deltaTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    window.clearTimeout(historyTimerRef.current); window.clearTimeout(listTimerRef.current); window.clearTimeout(deltaTimerRef.current);
  }, []);
  const appendDelta = useCallback((chunk: string) => {
    deltaBufferRef.current += chunk;
    if (deltaTimerRef.current !== undefined) return;
    deltaTimerRef.current = window.setTimeout(() => {
      deltaTimerRef.current = undefined;
      const pending = deltaBufferRef.current;
      deltaBufferRef.current = "";
      if (pending) setLiveDelta((value) => value + pending);
    }, DELTA_FLUSH_MS);
  }, []);
  // Drop the streamed text, including tokens still waiting to be shown.
  const clearDelta = useCallback(() => {
    window.clearTimeout(deltaTimerRef.current);
    deltaTimerRef.current = undefined;
    deltaBufferRef.current = "";
    setLiveDelta("");
  }, []);

  // Fetch one page of history, counted back from the newest message.
  const fetchPage = useCallback((offset: number) => api<{ messages: MessageDto[]; hasMore: boolean; nextOffset: number }>(
    `/api/sessions/${session.id}/messages?limit=100&offset=${offset}`,
  ), [session.id]);

  // Reload the newest page. Earlier pages the reader already pulled in are kept when the new
  // page still overlaps them, so a reload never throws away what they scrolled back to read.
  const loadMessages = useCallback(async () => {
    const page = await fetchPage(0);
    setHistory((current) => {
      const first = page.messages[0];
      const at = first ? current.messages.findIndex((message) => message.id === first.id) : -1;
      if (at <= 0) return { messages: page.messages, hasMore: page.hasMore, olderOffset: page.nextOffset };
      return { ...current, messages: [...current.messages.slice(0, at), ...page.messages] };
    });
  }, [fetchPage]);

  // Prepend the next older page. Offsets count from the newest message, so messages that
  // arrived since the last page shift it into overlap; drop those duplicates by id.
  const loadOlder = useCallback(async () => {
    if (loadingOlderRef.current || !historyRef.current.hasMore) return;
    loadingOlderRef.current = true; setLoadingOlder(true);
    try {
      const page = await fetchPage(historyRef.current.olderOffset);
      setHistory((current) => {
        const known = new Set(current.messages.map((message) => message.id));
        return {
          messages: [...page.messages.filter((message) => !known.has(message.id)), ...current.messages],
          hasMore: page.hasMore, olderOffset: page.nextOffset,
        };
      });
    } catch (cause) { setError(messageOf(cause)); }
    finally { loadingOlderRef.current = false; setLoadingOlder(false); }
  }, [fetchPage]);
  // Apply one server event to the transcript, interaction prompts and error state.
  const handleEvent = useCallback((event: ServerEvent) => {
    switch (event.type) {
      case "session.metadata": onSessionUpdate(event.payload as SessionDto); break;
      case "assistant.delta": appendDelta(String((event.payload as { text?: string }).text || "")); break;
      case "assistant.message": {
        const value = event.payload as MessageDto;
        setLiveMessages((current) => [...current.filter((item) => item.id !== value.id), value]);
        clearDelta();
        break;
      }
      case "tool.finished": {
        const block = event.payload as ContentBlockDto;
        const id = `tool-result-${block.toolUseId || event.seq}`;
        setLiveMessages((current) => [
          ...current.filter((item) => item.id !== id),
          { id, role: "assistant", blocks: [block] },
        ]);
        break;
      }
      case "interaction.question": setQuestion(event.payload as { interactionId: string; questions: QuestionDto[] }); break;
      case "interaction.permission": setPermission(event.payload as { interactionId: string; toolName: string; input: unknown }); break;
      case "interaction.resolved": {
        const id = String((event.payload as { interactionId?: string }).interactionId || "");
        setQuestion((current) => current?.interactionId === id ? null : current);
        setPermission((current) => current?.interactionId === id ? null : current);
        break;
      }
      case "external.changed": {
        // The CLI writes transcripts line by line, so coalesce bursts of changes into one reload.
        window.clearTimeout(listTimerRef.current);
        listTimerRef.current = window.setTimeout(onRefreshSessions, 500);
        if ((event.payload as { scope?: string }).scope !== "session") break;
        window.clearTimeout(historyTimerRef.current);
        historyTimerRef.current = window.setTimeout(() => {
          if (!turnLiveRef.current) loadMessages().catch((cause) => setError(messageOf(cause)));
        }, 400);
        break;
      }
      case "tasks.changed": setTasks((event.payload as TasksChangedDto).tasks); break;
      case "command.error": setError(String((event.payload as { message?: string }).message || "Operation failed")); break;
      case "turn.failed":
        setQuestion(null); setPermission(null);
        setError(String((event.payload as { message?: string }).message || "Turn failed"));
        break;
      case "turn.completed":
      case "turn.interrupted":
        setQuestion(null); setPermission(null); setLiveMessages([]); clearDelta();
        loadMessages().catch((cause) => setError(messageOf(cause))); onRefreshSessions(); break;
    }
  }, [appendDelta, clearDelta, loadMessages, onRefreshSessions, onSessionUpdate]);
  const live = useLiveSession(session.id, handleEvent);

  useEffect(() => { loadMessages().catch((cause) => setError(messageOf(cause))); }, [loadMessages]);
  // Send the composed message with its attachments and show it optimistically.
  const send = (text: string) => {
    try {
      live.send({ type: "send", text, uploadIds: uploads.map((upload) => upload.id) });
      if (text.trim()) setLiveMessages((current) => [...current, { id: `optimistic-${Date.now()}`, role: "user", blocks: [{ type: "text", text }] }]);
      setUploads([]); setError(""); return true;
    } catch (cause) { setError(messageOf(cause)); return false; }
  };

  // Upload each selected file and collect the returned attachment descriptors.
  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true); setError("");
    try {
      const next: UploadDto[] = [];
      for (const file of Array.from(files)) {
        const body = new FormData(); body.append("file", file);
        next.push(await api<UploadDto>(`/api/sessions/${session.id}/uploads`, { method: "POST", body }));
      }
      setUploads((current) => [...current, ...next]);
    } catch (cause) { setError(messageOf(cause)); }
    finally { setUploading(false); }
  };

  // Switch the permission mode, confirming the consequences of full access first.
  const changeMode = (mode: PermissionMode) => {
    if (mode === "bypassPermissions" && !window.confirm("Full access lets Claude run commands and modify files without confirmation. Switch anyway?")) return;
    try { live.send({ type: "set_mode", mode }); } catch (cause) { setError(messageOf(cause)); }
  };

  // Fork the session at the given message and hand the new session to the parent.
  const forkAt = async (messageId: string) => {
    try {
      const fork = await api<SessionDto>(`/api/sessions/${session.id}/fork`, {
        method: "POST", body: JSON.stringify({ messageId }),
      });
      onFork(fork);
    } catch (cause) { setError(messageOf(cause)); }
  };

  // Messages are memoized and only re-render when they change, so their fork handler must stay
  // the same function across renders; it calls through to the latest forkAt.
  const forkRef = useRef(forkAt);
  forkRef.current = forkAt;
  const handleFork = useCallback((messageId: string) => { void forkRef.current(messageId); }, []);

  const allMessages = useMemo(() => [...messages, ...liveMessages], [messages, liveMessages]);
  // The last turn stays unfolded while Claude is still working on it; finished turns fold their work.
  const turnActive = session.state === "running" || session.state === "waiting" || liveMessages.length > 0;
  turnLiveRef.current = turnActive || liveDelta.length > 0;
  const working = session.state === "running" || session.state === "waiting";
  // Ask the server to stop the turn. The button shows it is stopping until the turn ends; if
  // that never happens, it becomes a plain Stop again so it can be pressed once more.
  const stop = () => {
    try { live.send({ type: "interrupt" }); setStopping(true); setError(""); }
    catch (cause) { setError(messageOf(cause)); }
  };
  useEffect(() => { if (!working) setStopping(false); }, [working]);
  useEffect(() => {
    if (!stopping) return;
    const timer = window.setTimeout(() => setStopping(false), STOP_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [stopping]);
  return <Conversation
    id={session.id} project={project.name} title={session.title} state={session.state}
    tone={stateTone(session.state)} badge={stateLabel(session.state)} connection={live.status}
    messages={allMessages} turnActive={turnActive} liveDelta={liveDelta} handleFork={handleFork}
    hasMore={hasMore} loadingOlder={loadingOlder} loadOlder={loadOlder}
    working={working} stopping={stopping} stop={stop} send={send}
    canSend={live.status === "open"} canStop hasUploads={!!uploads.length}
    interaction={(question || permission) && <>
            {question && <QuestionCard value={question} onSubmit={(answers) => {
              try { live.send({ type: "answer", interactionId: question.interactionId, answers }); }
              catch (cause) { setError(messageOf(cause)); }
            }} />}
            {permission && <PermissionCard value={permission} onDecision={(decision, message) => {
              try { live.send({ type: "permission", interactionId: permission.interactionId, decision, message }); }
              catch (cause) { setError(messageOf(cause)); }
            }} />}
    </>}
    notices={<>
            <TasksTray tasks={tasks} onStop={(taskId) => {
              try { live.send({ type: "stop_task", taskId }); } catch (cause) { setError(messageOf(cause)); }
            }} />
            {error && <div className="inline-error"><CircleAlert size={15} /><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss"><X size={14} /></button></div>}
    </>}
    attachments={
uploads.length > 0 && <div className="upload-chips">{uploads.map((upload) => <div className={`upload-chip ${upload.isImage ? "image" : ""}`} key={upload.id}>
                <a href={upload.url} target="_blank" rel="noreferrer" title={`Preview ${upload.name}`}>
                  {upload.isImage ? <img src={upload.url} alt="" /> : <span className="file-glyph"><FileText size={15} /></span>}
                  <span className="upload-name">{upload.name}</span>
                </a>
                <button aria-label={`Remove ${upload.name}`} onClick={() => setUploads((items) => items.filter((item) => item.id !== upload.id))}><X size={12} /></button>
              </div>)}</div>
    }
    controls={<ComposerTools
      upload={files => void uploadFiles(files)} uploading={uploading}
      model={session.model} models={config.models}
      mode={session.permissionMode} modes={config.modes}
      effort={session.effortLevel} efforts={config.efforts}
      chooseModel={model => live.send({ type: "set_model", model })}
      chooseMode={mode => changeMode(mode as PermissionMode)}
      chooseEffort={effort => live.send({ type: "set_effort", effort: effort as EffortLevel })}
    />}
    details={
      <aside className="detail-panel">
        <div className="detail-card glass-surface" ref={panelGlass}>
          <div className="detail-section"><p className="section-label">Session</p><dl>
            <dt>Status</dt><dd><span className={`session-state ${session.state}`} />{stateLabel(session.state)}</dd>
            <dt>Branch</dt><dd className="trim"><GitBranch size={12} />{session.gitBranch || "—"}</dd><dt>Model</dt><dd className="mono trim">{session.model}</dd>
            <dt>Mode</dt><dd>{config.modes.find((mode) => mode.value === session.permissionMode)?.label}</dd>
            <dt>Effort</dt><dd>{config.efforts.find((effort) => effort.value === session.effortLevel)?.label}</dd>
          </dl></div>
          <div className="detail-section"><p className="section-label">Workspace</p><p className="path-card">{project.path}</p></div>
          {session.parentSessionId && <div className="detail-section"><p className="section-label">Fork</p><p className="muted">Forked from message <span className="mono">{session.parentMessageId?.slice(0, 8)}</span></p></div>}
          <div className="detail-tip"><ShieldCheck size={16} /><div><strong>Runs locally</strong><p>Tool calls, project files and credentials stay on this Mac.</p></div></div>
        </div>
      </aside>
    }
  />;
}
