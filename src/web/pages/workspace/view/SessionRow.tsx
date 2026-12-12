// One session in the sidebar: opens the session, and a kebab menu renames, archives or deletes it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Archive, ArchiveRestore, EllipsisVertical, Layers, Pencil, Trash2 } from "lucide-react";
import { relativeTime } from "@/shared/lib/format";
import { useImeGuard } from "@/shared/lib/ime";
import { GlassHighlight } from "@/shared/ui/GlassHighlight";
import { useGlass } from "@/shared/ui/glass";
import type { SessionDto } from "@shared/protocol";

export interface SessionActions {
  rename: (session: SessionDto, title: string) => Promise<void>;
  archive: (session: SessionDto, archived: boolean) => Promise<void>;
  remove: (session: SessionDto) => Promise<void>;
}

// Render the row; the title turns into a text field while renaming.
export function SessionRow({ session, active, onOpen, actions }: {
  session: SessionDto; active: boolean; onOpen: () => void; actions: SessionActions;
}) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const kebabRef = useRef<HTMLButtonElement>(null);
  const archived = session.archivedAt !== null;
  const busy = session.state === "running" || session.state === "waiting";

  return <div className={`session-row ${active ? "active" : ""} ${menu ? "menu-open" : ""} ${archived ? "archived" : ""}`} data-glass-option>
    <GlassHighlight />
    {renaming
      ? <RenameField session={session} onDone={async (title) => {
        setRenaming(false);
        if (title !== null && title !== session.title) await actions.rename(session, title);
      }} />
      : <button className="session-open" title={session.title} onClick={onOpen}>
        <span className={`session-state ${session.state}`} />
        <span><strong>{session.title}</strong><small>{relativeTime(session.updatedAt)}
          {session.backgroundTasks > 0 && <span className="session-tasks" title={`${session.backgroundTasks} background task${session.backgroundTasks === 1 ? "" : "s"} running`}>
            <Layers size={10} />{session.backgroundTasks}</span>}</small></span>
      </button>}
    {!renaming && <button ref={kebabRef} className="session-kebab" aria-label={`Actions for ${session.title}`} title="More actions"
      aria-haspopup="menu" aria-expanded={Boolean(menu)}
      onClick={() => setMenu(menu ? null : kebabRef.current!.getBoundingClientRect())}><EllipsisVertical size={15} /></button>}
    {menu && <SessionMenu anchor={menu} owner={kebabRef.current} onClose={() => { setMenu(null); kebabRef.current?.focus({ preventScroll: true }); }} items={[
      { label: "Rename", icon: Pencil, run: () => setRenaming(true) },
      archived
        ? { label: "Unarchive", icon: ArchiveRestore, run: () => actions.archive(session, false) }
        : { label: "Archive", icon: Archive, run: () => actions.archive(session, true) },
      { label: "Delete", icon: Trash2, danger: true, disabled: busy, hint: busy ? "Stop it first" : undefined, run: () => setConfirmDelete(true) },
    ]} />}
    {confirmDelete && <ConfirmDelete session={session} onCancel={() => setConfirmDelete(false)}
      onConfirm={async () => { await actions.remove(session); setConfirmDelete(false); }} />}
  </div>;
}

// Inline title editor: Enter or leaving the field saves, Escape cancels.
function RenameField({ session, onDone }: { session: SessionDto; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(session.title);
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const ime = useImeGuard<HTMLInputElement>();
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (title: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(title?.trim() ? title.trim().slice(0, 120) : null);
  };
  return <div className="session-rename">
    <span className={`session-state ${session.state}`} />
    <input ref={ref} className="input" value={value} maxLength={120} aria-label="Session name" {...ime.handlers}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !ime.isComposing(event)) { event.preventDefault(); finish(value); }
        if (event.key === "Escape") { event.preventDefault(); finish(null); }
      }}
      onBlur={() => finish(value)} />
  </div>;
}

interface MenuItem {
  label: string;
  icon: typeof Pencil;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
}

// Popup menu placed beside its kebab button, above everything (the sidebar clips its content).
// `owner` is the button that toggles it: a press there is left to that button's own click.
function SessionMenu({ anchor, owner, items, onClose }: { anchor: DOMRect; owner: HTMLElement | null; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const glass = useGlass<HTMLDivElement>("toolbar");
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const setRef = useCallback((node: HTMLDivElement | null) => {
    ref.current = node;
    return node ? glass(node) : undefined;
  }, [glass]);
  useLayoutEffect(() => {
    const menu = ref.current!;
    const { width, height } = menu.getBoundingClientRect();
    const below = anchor.bottom + 4 + height <= window.innerHeight - 8;
    setPosition({
      top: below ? anchor.bottom + 4 : Math.max(8, anchor.top - 4 - height),
      left: Math.min(Math.max(8, anchor.right - width), window.innerWidth - width - 8),
    });
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !owner?.contains(target)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    };
    // The menu is pinned to where the button was, so close it if anything scrolls or resizes.
    const away = (event: Event) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose, owner]);
  return createPortal(<div ref={setRef}
    className="session-menu glass-surface" role="menu" style={position ? { top: position.top, left: position.left } : { visibility: "hidden" }}>
    {items.map((item) => <button key={item.label} role="menuitem" className={item.danger ? "danger" : ""} disabled={item.disabled}
      onClick={() => { onClose(); item.run(); }}>
      <item.icon size={15} /><span>{item.label}</span>{item.hint && <small>{item.hint}</small>}
    </button>)}
  </div>, document.body);
}

// Ask before deleting: it removes Claude Code's own transcript file, which cannot be undone.
function ConfirmDelete({ session, onCancel, onConfirm }: { session: SessionDto; onCancel: () => void; onConfirm: () => Promise<void> }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    cancelRef.current?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") cancel.current(); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return createPortal(<div className="modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
    <section className="modal confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-delete-title" aria-describedby="confirm-delete-body">
      <header><div>
        <h2 id="confirm-delete-title">Delete this session?</h2>
        <p id="confirm-delete-body"><strong>{session.title}</strong> will be removed for good, {session.sdkSessionId
          ? "including its Claude Code history file, so the CLI can't resume it either"
          : "along with any files attached to it"}. This can't be undone.</p>
      </div></header>
      {error && <p className="form-error">{error}</p>}
      <footer>
        <button ref={cancelRef} className="btn" onClick={onCancel} disabled={working}>Cancel</button>
        <button className="btn danger" disabled={working} onClick={async () => {
          setWorking(true); setError("");
          try { await onConfirm(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); setWorking(false); }
        }}><Trash2 size={14} />{working ? "Deleting…" : "Delete"}</button>
      </footer>
    </section>
  </div>, document.body);
}
