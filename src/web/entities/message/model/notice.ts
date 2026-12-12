// Recognizes the notices Claude Code feeds back to Claude when a background task ends.

export interface TaskNotice {
  status: string;
  summary: string;
}

// Parse a user message that only carries task notifications, or return null for anything else.
export function parseTaskNotices(text: string): TaskNotice[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("<task-notification>")) return null;
  const notices: TaskNotice[] = [];
  for (const match of trimmed.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const field = (name: string) => match[1].match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1].trim() ?? "";
    notices.push({ status: field("status") || "finished", summary: field("summary") });
  }
  return notices.length ? notices : null;
}
