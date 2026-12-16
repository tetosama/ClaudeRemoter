import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, FolderOpen, LoaderCircle, Square } from "lucide-react";
import { MessageView, ProcessView, buildTranscript } from "@/entities/message";
import { useGlass } from "@/shared/ui/glass";
import { useImeGuard } from "@/shared/lib/ime";
import { Logo } from "@/shared/ui/Logo";
import { Markdown } from "@/shared/ui/Markdown";
import type { MessageDto } from "@shared/protocol";

type Props = {
  id: string; project: string; title: string; state: string; tone: string; badge: string; connection: string;
  messages: MessageDto[]; turnActive: boolean; liveDelta?: string; handleFork?: (id: string) => void;
  hasMore: boolean; loadingOlder: boolean; loadOlder: () => void; working: boolean; stopping: boolean;
  stop: () => void; send: (text: string) => boolean | Promise<boolean>; canSend: boolean; canStop: boolean; hasUploads?: boolean;
  interaction?: ReactNode; notices?: ReactNode; attachments?: ReactNode; controls?: ReactNode; details?: ReactNode;
  embedded?: boolean; zh?: boolean; hint?: string; enterSends?: boolean;
};

const touchPointer = typeof window !== "undefined" ? window.matchMedia?.("(pointer: coarse)") : undefined;
function subscribePointer(refresh: () => void) {
  touchPointer?.addEventListener("change", refresh);
  return () => touchPointer?.removeEventListener("change", refresh);
}
const usesTouch = () => touchPointer?.matches ?? false;

// Both entry points share the transcript, scroll anchoring, IME guard and composer.
export function Conversation(props: Props) {
  const { id, project, title, state, tone, badge, connection, messages: allMessages, turnActive,
    liveDelta, handleFork, hasMore, loadingOlder, loadOlder, working, stopping, stop, canSend, canStop,
    hasUploads, interaction, notices, attachments, controls, details, embedded, zh, hint } = props;
  const touch = useSyncExternalStore(subscribePointer, usesTouch, () => false);
  const enterSends = props.enterSends ?? !touch;
  const shortcut = enterSends
    ? (zh ? "回车发送 · Shift + 回车换行" : "Enter to send · Shift + Enter for a new line")
    : (zh ? "回车换行 · Ctrl/⌘ + 回车发送" : "Enter for a new line · Ctrl/⌘ + Enter to send");
  const [text, setText] = useState("");
  const send = () => {
    if (working || !canSend || (!text.trim() && !hasUploads)) return;
    const result = props.send(text);
    const clear = (ok: boolean) => {
      if (ok) { stickRef.current = true; setText(value => value === text ? "" : value); }
    };
    if (typeof result === "boolean") clear(result);
    else void result.then(clear);
  };
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;
  // Whether the transcript follows new content. It lets go once the reader scrolls up and
  // takes hold again when they come back to the bottom, send a message or tap the jump button.
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const ime = useImeGuard<HTMLTextAreaElement>();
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

  const first = allMessages[0]?.id;
  const previous = useRef(first);
  const previousHeight = useRef(0);
  const restoredRef = useRef(false);
  useLayoutEffect(() => {
    const element = transcriptRef.current;
    if (!element) return;
    if (previous.current && first !== previous.current && allMessages.some(m => m.id === previous.current)) {
      element.scrollTo({ top: element.scrollTop + element.scrollHeight - previousHeight.current, behavior: "instant" });
      restoredRef.current = true;
    }
    previousHeight.current = element.scrollHeight;
    previous.current = first;
  }, [first, allMessages]);
  useEffect(() => {
    const element = transcriptRef.current;
    // Older history landing above the reader is not new content to follow.
    if (restoredRef.current) { restoredRef.current = false; return; }
    if (element && stickRef.current) element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  }, [allMessages, !!interaction]);
  // Streamed text grows many times a second: keep up instantly, since restarting a smooth
  // scroll on every chunk stutters.
  useEffect(() => {
    const element = transcriptRef.current;
    if (element && liveDelta && stickRef.current) element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
  }, [liveDelta]);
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
      // Fetch earlier messages well before the reader reaches the top so scrolling rarely stalls.
      // Only once they have scrolled up themselves: the opening scroll to the bottom starts at 0.
      if (!stickRef.current && element.scrollTop < element.clientHeight * 1.5) void loadOlderRef.current();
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

  // Folding builds new message objects, so redo it only when the messages change, not on
  // every keystroke or streamed token, or every memoized message would render again.
  const transcript = useMemo(() => buildTranscript(allMessages, turnActive), [allMessages, turnActive]);
  const renderMessage = (message: MessageDto, key: string) => <MessageView key={key} message={message} zh={zh}
    onFork={message.id.startsWith("optimistic-") ? undefined : handleFork} />;
  // Keep the message box focused when send/stop is tapped: blurring it would close the keyboard
  // and, on phones, restore the hidden toolbar row so the button jumps out from under the finger.
  const keepComposerFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (textareaRef.current?.matches(":focus")) event.preventDefault();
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
    <div className="chat-layout" data-session-id={id}>
      <section className="chat-column">
        <header className="chat-header">
          <div><p className="eyebrow"><FolderOpen size={12} />{project}</p><h2>{title}</h2></div>
          <span className={`badge ${tone}`}><span className={`session-state ${state}`} />{badge}</span>
        </header>
        <div className="transcript scroll" ref={transcriptRef}>
          <div className="column">
            {hasMore && <div className="load-older" aria-live="polite">{embedded && !loadingOlder && <button onClick={loadOlder}>{zh ? "加载更早的消息" : "Load earlier messages"}</button>}{loadingOlder && <LoaderCircle size={16} className="spin" aria-label="Loading earlier messages" />}</div>}
            {!allMessages.length && !liveDelta && <div className="conversation-empty"><Logo size={36} /><h3>{zh ? "开始对话" : "Start here"}</h3><p>{embedded ? project : "Runs on this Mac and saves into Claude Code's native session history."}</p></div>}
            {transcript.map((item) => item.kind === "message" ? renderMessage(item.message, item.key) :
              <ProcessView key={item.key} stats={item.stats}>{() => item.messages.map((message, index) => renderMessage(message, `${message.id}-${index}`))}</ProcessView>)}
            {liveDelta && <div className="message assistant streaming"><div className="avatar"><Logo size={24} /></div><div className="message-body"><Markdown text={liveDelta} streaming /></div></div>}
            {working && !liveDelta && !interaction && <div className="message assistant waiting-row"><div className="avatar"><Logo size={24} /></div><div className="waiting"><i /><i /><i /></div></div>}
            {interaction}
          </div>
        </div>
        <div className="composer-wrap">
          <button className={`jump-bottom glass-surface ${showJump ? "visible" : ""}`} ref={jumpGlass} onMouseDown={keepComposerFocus}
            onClick={jumpToBottom} aria-label="Jump to latest" title="Jump to latest" tabIndex={showJump ? 0 : -1}><ArrowDown size={17} /></button>
          <div className="column">
            {notices}
            <div className="composer glass-surface" ref={composerGlass}>
              {attachments}
              <textarea disabled={embedded && !canSend && !working} aria-label={embedded ? (zh ? "发送消息" : "Message Harness") : "Message to Claude"} value={text} onChange={(event) => setText(event.target.value)}
                enterKeyHint={enterSends ? "send" : "enter"}
                {...ime.handlers} onKeyDown={(event) => {
                  if (event.key !== "Enter" || ime.isComposing(event)) return;
                  if (event.ctrlKey || event.metaKey || (enterSends && !event.shiftKey && !event.altKey)) {
                    event.preventDefault();
                    send();
                  }
                }}
                placeholder={embedded ? (working ? (zh ? "处理中…" : "Working…") : (zh ? "输入消息" : "Message Harness")) : working ? "Claude is working…" : "Message Claude"} rows={1} ref={textareaRef} />
              <div className="composer-actions">
                {controls}
                {embedded && text && <span className="char-count">{text.length} {zh ? "字符" : "characters"}</span>}
                <span className="spacer" />
                <span className={`connection ${connection}`} title={`Live connection: ${connection}`} />
                {working ?
                  <button key="stop" className="send-button stop-button glass-surface" ref={buttonGlass} onMouseDown={keepComposerFocus} onClick={stop} disabled={!canStop || stopping} aria-label={stopping ? (zh ? "停止中" : "Stopping") : (zh ? "停止" : "Stop")} title={stopping ? "Stopping…" : "Stop"} aria-busy={stopping}>
                    {stopping ? <LoaderCircle size={15} className="spin" /> : <><span className="ring" /><Square size={12} fill="currentColor" /></>}</button> :
                  <button key="send" className="send-button glass-surface" ref={buttonGlass} onMouseDown={keepComposerFocus} onClick={send} disabled={!canSend || (!text.trim() && !hasUploads)} aria-label={zh ? "发送" : "Send"} title={zh ? "发送" : "Send"}><ArrowUp size={17} strokeWidth={2.4} /></button>}
              </div>
            </div>
            {hint ? <p className="disclaimer">{hint}</p> : !touch && (
              <p className="disclaimer">{shortcut}{!embedded && " · Runs on this Mac"}</p>
            )}
          </div>
        </div>
      </section>
      {details}
    </div>
  );
}
