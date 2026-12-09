// Login page: collects the access password and starts the authenticated session.
import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { api, messageOf } from "@/shared/api/client";
import { Logo } from "@/shared/ui/Logo";
import { useGlass } from "@/shared/ui/glass";

// Collect the access password, authenticate against the backend and continue into the workspace.
export function Login({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  const glass = useGlass<HTMLElement>("auth");
  // Post the password to the login endpoint and report success or the error.
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await api("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) });
      onSuccess();
    } catch (cause) {
      setError(messageOf(cause)); setShake((value) => value + 1); setPassword("");
    } finally { setBusy(false); }
  };
  return (
    <main className="auth">
      <div className="auth-backdrop" data-glass-backdrop aria-hidden="true" />
      <section className="auth-panel glass-surface" aria-label="Sign in" ref={glass}>
        <div className="auth-brand"><Logo size={34} /><span>Claude Remoter</span></div>
        <h1>Welcome back</h1>
        <p className="auth-sub">Continue the Claude Code sessions running on this Mac.</p>
        <form onSubmit={submit}>
          <div className="field">
            <label className="label" htmlFor="password">Access password</label>
            <div className="password-input">
              <input id="password" className="input" autoFocus autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} type={visible ? "text" : "password"}
                value={password} onChange={(event) => setPassword(event.target.value)} placeholder="The password you set during setup" />
              <button type="button" className="btn ghost icon sm" onClick={() => setVisible((value) => !value)}
                aria-label={visible ? "Hide password" : "Show password"}>{visible ? <EyeOff size={15} /> : <Eye size={15} />}</button>
            </div>
          </div>
          {error && <p key={shake} className="form-error shake" role="alert">{error}</p>}
          <button className="btn primary lg auth-submit" disabled={busy || !password} aria-label="Enter workspace">
            {busy ? <LoaderCircle size={16} className="spin" /> : <>Enter workspace<ArrowRight size={16} /></>}
          </button>
          <p className="auth-hint"><span className="dot ok" /> HTTPS · Single user · Local-first</p>
        </form>
      </section>
    </main>
  );
}
