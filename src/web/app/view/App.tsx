// Root component: checks authentication once and routes between the splash, login and workspace screens.
import { useEffect, useState } from "react";
import { DshWorkspace } from "../../dsh/Workspace";
import { Login } from "@/pages/login";
import { Workspace } from "@/pages/workspace";
import { api } from "@/shared/api/client";
import { Logo } from "@/shared/ui/Logo";

// Decide which screen to show based on the current authentication state.
export function App() {
  const [dsh, setDsh] = useState(false);
  const [auth, setAuth] = useState<"loading" | "in" | "out">("loading");
  useEffect(() => {
    api<{ authenticated: boolean; backend?:string }>("/api/auth/status")
      .then((value) => { setDsh(value.backend === "dsh"); setAuth(value.authenticated ? "in" : "out"); })
      .catch(() => setAuth("out"));
  }, []);
  if (auth === "loading") return <Splash />;
  if (auth === "out") return <Login onSuccess={() => setAuth("in")} />;
  if (dsh) return <DshWorkspace onLogout={() => setAuth("out")} />;
  return <Workspace onLogout={() => setAuth("out")} />;
}

// Show the branded splash screen while the authentication check is pending.
function Splash() {
  return <main className="splash"><Logo size={40} animated /><p>Connecting to this Mac…</p></main>;
}
