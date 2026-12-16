import type { MessageDto } from "@shared/protocol";
/** Host-owned immutable snapshots. Use one adapter per authenticated session. */
export type Snapshot = {
  id: string; title: string; workspace: string; model: string;
  connection: "online" | "syncing" | "offline";
  state: string; busy: boolean; stopping: boolean; hasMore: boolean; loadingOlder: boolean;
  dsh?: { revision: number; changes: number; grants: string[] };
  capabilities: { send: boolean; stop: boolean; decide: boolean };
  messages: ReadonlyArray<MessageDto>;
  approval?: {
    id: string; tool: string; summary: string; digest: string; expiresAt: number;
    state: "pending" | "expired" | "resolved";
  };
};
export interface Adapter {
  getSnapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  native?(action: string, input: Record<string, unknown>): Promise<object>;
  loadOlder(): void;
  send(text: string): boolean;
  interrupt(): void;
  decide(id: string, decision: "allow_once" | "deny"): void;
}
export type Display = { theme: "dark" | "light"; locale: string; enterSends?: boolean };
export type Options = Display & { adapter: Adapter; onError?: () => void };
export interface Mounted { update(options: Display): void; dispose(): void }
