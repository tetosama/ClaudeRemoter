import { describe, expect, it } from "vitest";
import { parseTaskNotices } from "../../src/web/entities/message/model/notice.js";

describe("task notices", () => {
  it("reads status and summary from each notification", () => {
    const text = "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command \"sleep 1\" completed (exit code 0)</summary>\n</task-notification>\n"
      + "<task-notification><status>killed</status><summary>Task stopped</summary></task-notification>";
    expect(parseTaskNotices(text)).toEqual([
      { status: "completed", summary: "Background command \"sleep 1\" completed (exit code 0)" },
      { status: "killed", summary: "Task stopped" },
    ]);
  });

  it("leaves ordinary messages alone", () => {
    expect(parseTaskNotices("please check <task-notification> handling")).toBeNull();
    expect(parseTaskNotices("hello")).toBeNull();
  });
});
