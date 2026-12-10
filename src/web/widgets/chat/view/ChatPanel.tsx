// Chat panel: transcript, live streaming, uploads, interaction cards and the message composer.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { MessageView, ProcessView, buildTranscript } from "@/entities/message";
import { useLiveSession } from "@/features/live-session";
import { Markdown } from "@/shared/ui/Markdown";
import { PermissionCard, QuestionCard } from "./InteractionCards";
import { api, messageOf } from "@/shared/api/client";
import { stateLabel } from "@/shared/lib/labels";
import { Logo } from "@/shared/ui/Logo";
import { useGlass } from "@/shared/ui/glass";
import {
  ArrowDown, ArrowUp, CircleAlert, FileText, FolderOpen, GitBranch, LoaderCircle, Paperclip, ShieldCheck, Square, X,
} from "lucide-react";
import type {
  AppConfigDto, ContentBlockDto, EffortLevel, MessageDto, PermissionMode, ProjectDto,
  QuestionDto, ServerEvent, SessionDto, SessionState, UploadDto,
} from "@shared/protocol";

// Pick the badge colour for a session state.
function stateTone(state: SessionState): string {
  return ({ running: "success", waiting: "warning", error: "danger", interrupted: "", idle: "", draft: "accent" } as Record<SessionState, string>)[state];
}

// Host the conversation: history, live stream, uploads, interaction cards and the composer.
export function ChatPanel({ session, project, config, onSessionUpdate, onRefreshSessions, onFork }: {
  session: SessionDto; project: ProjectDto; config: AppConfigDto;
  onSessionUpdate: (session: SessionDto) => void; onRefreshSessions: () => void; onFork: (session: SessionDto) => void;
}) {
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [liveMessages, setLiveMessages] = useState<MessageDto[]>([]);
  const [liveDelta, setLiveDelta] = useState("");
  const [text, setText] = useState("");
  const [uploads, setUploads] = useState<UploadDto[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [olderOffset, setOlderOffset] = useState(0);
  const [question, setQuestion] = useState<{ interactionId: string; questions: QuestionDto[] } | null>(null);
  const [permission, setPermission] = useState<{ interactionId: string; toolName: string; input: unknown } | null>(null);
  // Whether the transcript follows new content. It lets go once the reader scrolls up and
  // takes hold again when they come back to the bottom, send a message or tap the jump button.
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Grow the composer with its text (CSS max-height caps it); iOS Safari has no field-sizing.
  useLayoutEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [text]);
  const composerGlass = useGlass<HTMLDivElement>("composer");
  const buttonGlass = useGlass<HTMLButtonElement>("button");
  const jumpGlass = useGlass<HTMLButtonElement>("button");
  const panelGlass = useGlass<HTMLDivElement>("panel");
  // Whether a turn is streaming in this panel; external reloads wait for it to finish.
  const turnLiveRef = useRef(false);
  const historyTimerRef = useRef<number | undefined>(undefined);
  const listTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => { window.clearTimeout(historyTimerRef.current); window.clearTimeout(listTimerRef.current); }, []);

  // Fetch a page of history, replacing or prepending it depending on the direction.
  const loadMessages = useCallback(async (offset = 0, prepend = false) => {
    const result = await api<{ messages: MessageDto[]; hasMore: boolean; nextOffset: number }>(
      `/api/sessions/${session.id}/messages?limit=100&offset=${offset}`,
    );
    setMessages((current) => prepend ? [...result.messages, ...current] : result.messages);
    setHasMore(result.hasMore); setOlderOffset(result.nextOffset);
  }, [session.id]);

  // Apply one server event to the transcript, interaction prompts and error state.
  const handleEvent = useCallback((event: ServerEvent) => {
    switch (event.type) {
      case "session.metadata": onSessionUpdate(event.payload as SessionDto); break;
      case "assistant.delta": setLiveDelta((value) => value + String((event.payload as { text?: string }).text || "")); break;
      case "assistant.message": {
        const value = event.payload as MessageDto;
        setLiveMessages((current) => [...current.filter((item) => item.id !== value.id), value]);
        setLiveDelta("");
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
      case "command.error": setError(String((event.payload as { message?: string }).message || "Operation failed")); break;
      case "turn.failed":
        setQuestion(null); setPermission(null);
        setError(String((event.payload as { message?: string }).message || "Turn failed"));
        break;
      case "turn.completed":
      case "turn.interrupted":
        setQuestion(null); setPermission(null); setLiveMessages([]); setLiveDelta("");
        loadMessages().catch((cause) => setError(messageOf(cause))); onRefreshSessions(); break;
    }
  }, [loadMessages, onRefreshSessions, onSessionUpdate]);
  const live = useLiveSession(session.id, handleEvent);

  useEffect(() => { loadMessages().catch((cause) => setError(messageOf(cause))); }, [loadMessages]);
  useEffect(() => {
    const element = transcriptRef.current;
    if (element && stickRef.current) element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  }, [messages, liveMessages, liveDelta, question, permission]);
  // Keep the conversation anchored to its bottom while its box changes height. Opening the
  // keyboard hides the top bar, compacts the composer and then shrinks the whole app to the
  // visible area; without this the messages would jump at each step instead of staying put.
  useEffect(() => {
    const element = transcriptRef.current;
    if (!element) return;
    let height = element.clientHeight;
    let fromBottom = element.scrollHeight - element.scrollTop - height;
    let lastTop = element.scrollTop;
    const remember = () => {
      fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
      // Only an upward scroll lets go: following new content only ever scrolls down.
      if (fromBottom < 80) stickRef.current = true;
      else if (element.scrollTop < lastTop - 1) stickRef.current = false;
      lastTop = element.scrollTop;
      setShowJump(!stickRef.current);
    };
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === height) return;
      height = element.clientHeight;
      element.scrollTo({ top: element.scrollHeight - height - fromBottom, behavior: "instant" });
    });
    element.addEventListener("scroll", remember, { passive: true });
    observer.observe(element);
    return () => { observer.disconnect(); element.removeEventListener("scroll", remember); };
  }, []);

  // Send the composed message with its attachments and show it optimistically.
  const send = () => {
    try {
      stickRef.current = true;
      live.send({ type: "send", text, uploadIds: uploads.map((upload) => upload.id) });
      if (text.trim()) setLiveMessages((current) => [...current, { id: `optimistic-${Date.now()}`, role: "user", blocks: [{ type: "text", text }] }]);
      setText(""); setUploads([]); setError("");
    } catch (cause) { setError(messageOf(cause)); }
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

  const allMessages = [...messages, ...liveMessages];
  // The last turn stays unfolded while Claude is still working on it; finished turns fold their work.
  const turnActive = session.state === "running" || session.state === "waiting" || liveMessages.length > 0;
  turnLiveRef.current = turnActive || liveDelta.length > 0;
  const transcript = buildTranscript(allMessages, turnActive);
  const renderMessage = (message: MessageDto, key: string) => <MessageView key={key} message={message}
    onFork={message.id.startsWith("optimistic-") ? undefined : () => forkAt(message.id)} />;
  const working = session.state === "running" || session.state === "waiting";
  // Keep the message box focused when send/stop is tapped: blurring it would close the keyboard
  // and, on phones, restore the hidden toolbar row so the button jumps out from under the finger.
  const keepComposerFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (document.activeElement === textareaRef.current) event.preventDefault();
  };
  // Scroll to the newest message and follow new content again.
  const jumpToBottom = () => {
    const element = transcriptRef.current;
    if (!element) return;
    stickRef.current = true;
    setShowJump(false);
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  };
  return (
    <div className="chat-layout" data-session-id={session.id}>
      <section className="chat-column">
        <header className="chat-header">
          <div><p className="eyebrow"><FolderOpen size={12} />{project.name}</p><h2>{session.title}</h2></div>
          <span className={`badge ${stateTone(session.state)}`}><span className={`session-state ${session.state}`} />{stateLabel(session.state)}</span>
        </header>
        <div className="transcript scroll" ref={transcriptRef}>
          <div className="column">
            {hasMore && <button className="load-older btn sm" onClick={() => loadMessages(olderOffset, true)}>Load earlier messages</button>}
            {!allMessages.length && !liveDelta && <div className="conversation-empty"><Logo size={36} /><h3>Start here</h3><p>Runs on this Mac and saves into Claude Code's native session history.</p></div>}
            {transcript.map((item) => item.kind === "message" ? renderMessage(item.message, item.key) :
              <ProcessView key={item.key} stats={item.stats}>{item.messages.map((message, index) => renderMessage(message, `${message.id}-${index}`))}</ProcessView>)}
            {liveDelta && <div className="message assistant streaming"><div className="avatar"><Logo size={24} /></div><div className="message-body"><Markdown text={liveDelta} streaming /></div></div>}
            {working && !liveDelta && !question && !permission && <div className="message assistant waiting-row"><div className="avatar"><Logo size={24} /></div><div className="waiting"><i /><i /><i /></div></div>}
            {question && <QuestionCard value={question} onSubmit={(answers) => {
              try { live.send({ type: "answer", interactionId: question.interactionId, answers }); }
              catch (cause) { setError(messageOf(cause)); }
            }} />}
            {permission && <PermissionCard value={permission} onDecision={(decision, message) => {
              try { live.send({ type: "permission", interactionId: permission.interactionId, decision, message }); }
              catch (cause) { setError(messageOf(cause)); }
            }} />}
          </div>
        </div>
        <div className="composer-wrap">
          <button className={`jump-bottom glass-surface ${showJump ? "visible" : ""}`} ref={jumpGlass} onMouseDown={keepComposerFocus}
            onClick={jumpToBottom} aria-label="Jump to latest" title="Jump to latest" tabIndex={showJump ? 0 : -1}><ArrowDown size={17} /></button>
          <div className="column">
            {error && <div className="inline-error"><CircleAlert size={15} /><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss"><X size={14} /></button></div>}
            <div className="composer glass-surface" ref={composerGlass}>
              {uploads.length > 0 && <div className="upload-chips">{uploads.map((upload) => <div className={`upload-chip ${upload.isImage ? "image" : ""}`} key={upload.id}>
                <a href={upload.url} target="_blank" rel="noreferrer" title={`Preview ${upload.name}`}>
                  {upload.isImage ? <img src={upload.url} alt="" /> : <span className="file-glyph"><FileText size={15} /></span>}
                  <span className="upload-name">{upload.name}</span>
                </a>
                <button aria-label={`Remove ${upload.name}`} onClick={() => setUploads((items) => items.filter((item) => item.id !== upload.id))}><X size={12} /></button>
              </div>)}</div>}
              <textarea aria-label="Message to Claude" value={text} onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }}
                placeholder={working ? "Claude is working…" : "Message Claude"} rows={1} ref={textareaRef} />
              <div className="composer-actions">
                <label className="attach-button tool-btn" title="Upload images or files">{uploading ? <LoaderCircle size={17} className="spin" /> : <Paperclip size={17} />}<input type="file" multiple onChange={(event) => {
                  void uploadFiles(event.target.files); event.currentTarget.value = "";
                }} /></label>
                <div className="composer-session-controls">
                  <PillSelect className="composer-model" label="Model" value={session.model} display={session.model}
                    onChange={(model) => live.send({ type: "set_model", model })}>
                    {config.models.map((model) => <option key={model}>{model}</option>)}
                  </PillSelect>
                  <PillSelect className="composer-mode" label="Mode" value={session.permissionMode}
                    display={config.modes.find((mode) => mode.value === session.permissionMode)?.label}
                    onChange={(mode) => changeMode(mode as PermissionMode)}>
                    {config.modes.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
                  </PillSelect>
                  <PillSelect className="composer-effort" label="Effort" value={session.effortLevel}
                    display={config.efforts.find((effort) => effort.value === session.effortLevel)?.label}
                    onChange={(effort) => live.send({ type: "set_effort", effort: effort as EffortLevel })}>
                    {config.efforts.map((effort) => <option key={effort.value} value={effort.value}>{effort.label}</option>)}
                  </PillSelect>
                </div>
                <span className="spacer" />
                <span className={`connection ${live.status}`} title={`Live connection: ${live.status}`} />
                {working ?
                  <button key="stop" className="send-button stop-button glass-surface" ref={buttonGlass} onMouseDown={keepComposerFocus} onClick={() => live.send({ type: "interrupt" })} aria-label="Stop" title="Stop"><span className="ring" /><Square size={12} fill="currentColor" /></button> :
                  <button key="send" className="send-button glass-surface" ref={buttonGlass} onMouseDown={keepComposerFocus} onClick={send} disabled={live.status !== "open" || (!text.trim() && !uploads.length)} aria-label="Send" title="Send"><ArrowUp size={17} strokeWidth={2.4} /></button>}
              </div>
            </div>
            <p className="disclaimer">Enter to send · Shift + Enter for a new line · Runs on this Mac</p>
          </div>
        </div>
      </section>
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
    </div>
  );
}

// A select drawn as a pill that is exactly as wide as its current label (iOS has no field-sizing);
// the real select lies invisibly on top so taps still open the native picker.
function PillSelect({ className, label, value, display, onChange, children }: {
  className: string; label: string; value: string; display?: string; onChange: (value: string) => void; children: ReactNode;
}) {
  return <span className={`select-pill ${className}`} title={label}>
    <span className="select-pill-label">{display ?? value}</span>
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>{children}</select>
  </span>;
}
