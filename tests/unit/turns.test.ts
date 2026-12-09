import { describe, expect, it } from "vitest";
import { buildTranscript, describeProcess } from "../../src/web/entities/message/model/turns.js";
import type { MessageDto } from "../../src/shared/protocol.js";

const user = (id: string, text: string): MessageDto => ({ id, role: "user", blocks: [{ type: "text", text }] });
const say = (id: string, text: string): MessageDto => ({ id, role: "assistant", blocks: [{ type: "text", text }] });
const think = (id: string): MessageDto => ({ id, role: "assistant", blocks: [{ type: "thinking", text: "hmm" }] });
const call = (id: string): MessageDto => ({ id, role: "assistant", blocks: [{ type: "tool_use", toolUseId: id, toolName: "Bash", input: {} }] });
const result = (id: string): MessageDto => ({ id, role: "user", blocks: [{ type: "tool_result", toolUseId: id, result: "ok" }] });

describe("transcript folding", () => {
  const turn = [user("u1", "do it"), think("a1"), say("a2", "Checking."), call("t1"), result("r1"), say("a3", "Done.")];

  it("folds a finished turn down to its prompt and final answer", () => {
    const items = buildTranscript(turn);
    expect(items.map((item) => item.kind)).toEqual(["message", "process", "message"]);
    expect(items[0]).toMatchObject({ kind: "message", message: { id: "u1" } });
    expect(items[2]).toMatchObject({ kind: "message", message: { id: "a3" } });
    const process = items[1];
    if (process.kind !== "process") throw new Error("expected process");
    expect(process.messages.map((message) => message.id)).toEqual(["a1", "a2", "t1", "r1"]);
    expect(describeProcess(process.stats)).toBe("1 tool call · 1 thought · 1 note");
  });

  it("leaves the running last turn unfolded but folds earlier ones", () => {
    const items = buildTranscript([...turn, user("u2", "again"), think("b1"), call("t2")], true);
    expect(items.map((item) => item.kind)).toEqual(["message", "process", "message", "message", "message", "message"]);
    expect(items.slice(3).map((item) => item.kind === "message" && item.message.id)).toEqual(["u2", "b1", "t2"]);
  });

  it("splits a message that mixes work and the final answer", () => {
    const mixed: MessageDto = { id: "m", role: "assistant", blocks: [
      { type: "tool_use", toolUseId: "x", toolName: "Read", input: {} }, { type: "thinking", text: "ok" }, { type: "text", text: "Answer" },
    ] };
    const items = buildTranscript([user("u", "q"), mixed]);
    expect(items.map((item) => item.kind)).toEqual(["message", "process", "message"]);
    expect(items[2]).toMatchObject({ message: { id: "m", blocks: [{ type: "text", text: "Answer" }] } });
  });

  it("shows plain answers without a fold", () => {
    expect(buildTranscript([user("u", "hi"), say("a", "hello")]).map((item) => item.kind)).toEqual(["message", "message"]);
  });

  it("folds work that precedes the first loaded prompt", () => {
    const items = buildTranscript([call("t0"), result("r0"), say("a0", "tail"), user("u", "next")]);
    expect(items.map((item) => item.kind)).toEqual(["process", "message", "message"]);
  });
});
