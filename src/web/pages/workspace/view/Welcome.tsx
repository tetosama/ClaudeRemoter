// Empty-state prompt that invites the user to create a session or add a project.
import { FolderPlus, SquarePen } from "lucide-react";
import type { ProjectDto } from "@shared/protocol";
import { Logo } from "@/shared/ui/Logo";

// Invite the user to create a session or, without a project, to add one first.
export function Welcome({ project, onCreate, onAddProject }: { project: ProjectDto | null; onCreate: () => void; onAddProject: () => void }) {
  return <div className="welcome">
    <Logo size={44} animated />
    <div className="hero">
      <h1>{project ? <>Start in <span className="name">{project.name}</span></> : <>Bring <span className="name">Claude Code</span> to any screen</>}</h1>
      <p>{project ? "Create a session, or continue an existing conversation from the sidebar." : "Pick a project directory on this Mac first; past sessions are grouped automatically."}</p>
    </div>
    <button className="btn primary lg" onClick={project ? onCreate : onAddProject}>
      {project ? <><SquarePen size={16} />New session</> : <><FolderPlus size={16} />Add project directory</>}
    </button>
  </div>;
}
