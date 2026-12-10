// Modal dialog for browsing the Mac filesystem and adding a project directory.
import { useEffect, useState } from "react";
import { ArrowUp, CircleAlert, Folder, X } from "lucide-react";
import { api, messageOf } from "@/shared/api/client";
import { useImeGuard } from "@/shared/lib/ime";
import type { ProjectDto } from "@shared/protocol";

// Present the modal dialog that browses directories and adds one as a project.
export function DirectoryPicker({ onClose, onAdded }: { onClose: () => void; onAdded: (project: ProjectDto) => void }) {
  const [path, setPath] = useState("");
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<Array<{ name: string; path: string }>>([]);
  const [error, setError] = useState("");
  const ime = useImeGuard<HTMLInputElement>();
  // Fetch the directory listing for the given path, or the root when omitted.
  const browse = async (target?: string) => {
    try {
      const result = await api<{ path: string; parent: string | null; entries: Array<{ name: string; path: string }> }>(`/api/fs${target ? `?path=${encodeURIComponent(target)}` : ""}`);
      setPath(result.path); setParent(result.parent); setEntries(result.entries); setError("");
    } catch (cause) { setError(messageOf(cause)); }
  };
  useEffect(() => { browse(); }, []);
  // Register the currently selected directory as a new project.
  const add = async () => {
    try { onAdded(await api<ProjectDto>("/api/projects", { method: "POST", body: JSON.stringify({ path }) })); }
    catch (cause) { setError(messageOf(cause)); }
  };
  return <div className="modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal" role="dialog" aria-modal="true" aria-label="Select project directory">
    <header><div><h2>Select project directory</h2><p>Browse this Mac and pick the folder Claude Code should work in.</p></div><button className="btn ghost icon sm" onClick={onClose} aria-label="Close"><X size={16} /></button></header>
    <div className="path-input"><input className="input mono" value={path} onChange={(event) => setPath(event.target.value)}
      {...ime.handlers} onKeyDown={(event) => { if (event.key === "Enter" && !ime.isComposing(event)) browse(path); }} /><button className="btn" onClick={() => browse(path)}>Go</button></div>
    <div className="directory-list">{parent && <button onClick={() => browse(parent)}><span><ArrowUp size={15} /></span><strong>Up one level</strong></button>}
      {entries.map((entry) => <button key={entry.path} onDoubleClick={() => browse(entry.path)} onClick={() => setPath(entry.path)} className={path === entry.path ? "selected" : ""}><span><Folder size={15} /></span><strong>{entry.name}</strong><small>Double-click to open</small></button>)}</div>
    {error && <p className="form-error"><CircleAlert size={14} />{error}</p>}<footer><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={add}>Use this directory</button></footer>
  </section></div>;
}
