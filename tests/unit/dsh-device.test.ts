import { describe, expect, it } from "vitest";
import { detail, follow, pageOf, project, request, response } from "../../src/server/dsh/device.mjs";
import { dshClient } from "../../src/web/dsh/api";

const clean = (s: string) => s.replaceAll("SENSITIVE", "[redacted]");
const cursor = (n: number) => "before-" + n;
const result = (seq: number, id: string, value: string) => ({
  type:"tool/result", seq, data:{message:{toolCallId:id, isError:true, exitCode:3, content:value}}
});

describe("DSH timeline", () => {
  it("omits unverified reasoning, hidden prompts and proposed tool arguments", () => {
    const message = {content:[{type:"reasoning",text:"private"}, {type:"tool-call", input:"private"}, {type:"text",text:"ok"}]};
    const item = project({type:"assistant/message",seq:9,data:{message,stream:[{type:"reasoning-chunks",dt:[0,27,42]}]}},clean);
    expect(item.blocks).toEqual([{type:"thinking",text:"",durationMs:69,status:"done"},{type:"text",text:"ok"}]);
    expect(project({type:"user/message",data:{source:{kind:"system"},content:"private"}},clean)).toBeUndefined();
    expect(project({type:"assistant/attempt",data:{message}},clean)).toBeUndefined();
  });

  const source = {kind:"model",provider:"chatocv",model:"deepseek-v4.1-flash-1214"};
  const reply = (content:object[], origin = source) => ({
    type:"assistant/message", seq:1, data:{message:{role:"assistant",source:origin,content}}
  });

  it.each([
    source,
    {...source, model:"selected-large"},
    {...source, model:"new-model-v2"},
    {...source, provider:"local", model:"custom/agent:latest"},
  ])("sanitizes completed steps from $provider/$model", async origin => {
    const content = [
      {type:"reasoning", text:"<signature>private</signature>\nShown SENSITIVE", signature:"private"},
      {type:"reasoning", text:"private",hidden:true},
      {type:"reasoning", text:"private",private:true},
      {type:"reasoning", text:"private",redacted:true},
      {type:"reasoning", text:"<signature>private"},
      {type:"reasoning", text:"Second"},
      {type:"text", text:"Answer"}
    ];
    const event = reply(content, origin);
    const item = project(event,clean);
    expect(item.blocks[0].text).toBe("Shown [redacted]\n\nSecond");
    expect(JSON.stringify(item)).not.toMatch(/private|SENSITIVE/);
    expect(project(reply(content,{...origin,kind:"system"}),clean).blocks[0].text).toBe("");
    const untrusted = {...event.data.message,role:"user"};
    expect(project({...event,data:{message:untrusted}},clean).blocks[0].text).toBe("");
    const updates:any[] = [];
    const reader = await follow({
      port:{async *follow(){yield {type:"snapshot",records:[],cursor:0}; yield {type:"event",event};}},
      signal:new AbortController().signal, clean, redactor:()=>({push:clean}), cursor,
      publish:(name:string,data:object)=>updates.push([name,data])
    });
    await reader.pump();
    expect(updates[0][1].item).toEqual(pageOf([event],false,clean,cursor).items[0]);
    expect(updates[0][1].item.blocks[0].text).toBe(item.blocks[0].text);
  });

  it("keeps long Thinking and answer pages independent under the same event cursor", async () => {
    const thought = "T".repeat(8191)+"🌞SENSITIVE";
    const answer = "A".repeat(8192)+"尾部";
    const events = [reply([{type:"reasoning",text:thought},{type:"text",text:answer}],
      {...source, provider:"local", model:"custom/agent:latest"})];
    const [a,b] = pageOf(events,false,clean,cursor).items[0].blocks;
    expect(a.more).toEqual(b.more);
    const port = {page:async()=>({events})};
    const first = await detail(port,"s",1,a.text.length,clean);
    const second = await detail(port,"s",1,b.text.length,clean);
    expect(a.text + first.thinking.part).toBe(clean(thought));
    expect(b.text + second.part).toBe(answer);
    expect(first.thinking.more).toBe(false);
    expect(second.more).toBe(false);
  });

  it("keeps only per-reply counts in history and includes cached input exactly once", () => {
    const message = {content:[{type:"text",text:"Done"}]};
    const usage = {inputTokens:26,outputTokens:108,cacheReadTokens:10240,cacheWriteTokens:1024,
      totalTokens:11398,reasoningTokens:40,metadata:"private"};
    const reply = (seq: number, usage?: object) => ({type:"assistant/message",seq,data:{message,usage}});
    const {items} = pageOf([reply(1,usage),reply(2,{inputTokens:3,outputTokens:4}),reply(3),
      reply(4,{inputTokens:-1,outputTokens:4}),result(5,"t","ok")],true,clean,cursor);
    expect(items.map((m:any) => m.usage)).toEqual([
      {inputTokens:11290,outputTokens:108,cacheReadTokens:10240,cacheWriteTokens:1024},
      {inputTokens:3,outputTokens:4},undefined,undefined,undefined,
    ]);
  });

  it("matches parallel calls by ID when results arrive in reverse order", () => {
    const events = ["alpha","beta"].map((callId,i) => ({type:"tool/call",seq:i+1,data:{
      callId, name:"run_shell_command", arguments:{command:"echo SENSITIVE",env:"private",body:"private"}
    }}));
    const page = pageOf([...events,result(3,"beta","SENSITIVE"),result(4,"alpha","error")],true,clean,cursor);
    expect(JSON.stringify(page)).not.toMatch(/private|SENSITIVE|alpha|beta/);
    const [a,b,second,first] = page.items.map((m:any) => m.blocks[0]);
    expect(a.command).toBe("echo [redacted]");
    expect(a.toolUseId).not.toBe(b.toolUseId);
    expect(first.toolUseId).toBe(a.toolUseId);
    expect(second).toMatchObject({toolUseId:b.toolUseId,isError:true,exitCode:3,result:"[redacted]"});
    expect(page.older_cursor).toBe(cursor(1));
  });

  it("pages a result after redaction without breaking Unicode", async () => {
    const value = "a".repeat(8191)+"🌞SENSITIVE";
    const events = [result(27,"id",value)];
    const block = pageOf(events,false,clean,cursor).items[0].blocks[0];
    expect(block.more).toBe(cursor(27));
    expect(block.result).toHaveLength(8191);
    const rest = await detail({page:async () => ({events})},"s",27,block.result.length,clean);
    expect(rest).toEqual({part:"🌞[redacted]",more:false});
  });

  it("replaces an active attempt once and requests a snapshot when a sequence is missing", async () => {
    const frames = [
      {type:"snapshot",cursor:1,records:[{event:{type:"turn/start",seq:1,data:{turn:4}}}],
        assistantStream:{revision:7,activeAttempt:{attemptId:"a",stream:[{type:"reasoning-chunks",texts:["private"]}]}}},
      {type:"event",event:{type:"assistant/message",seq:2,data:{message:{content:[{type:"text",text:"ok"}]},stream:[{type:"usage",usage:{inputTokens:70,outputTokens:5,totalTokens:95}}]}}},
      {type:"event",event:{type:"assistant/message",seq:2}},
      {type:"event",event:result(4,"unknown","later")}
    ];
    const published:any[] = [];
    const reader = await follow({port:{async *follow(){yield* frames;}},signal:new AbortController().signal,
      redactor:()=>({push:clean}),clean,cursor,publish:(name:string,data:object)=>published.push([name,data])});
    expect(reader.snapshot.turn).toBe("4");
    expect(reader.snapshot.items[0].blocks).toEqual([{type:"thinking",status:"running",text:""}]);
    await reader.pump();
    expect(published.map(([name])=>name)).toEqual(["timeline/patch","timeline/reset"]);
    const applied = dshClient.patch(reader.snapshot.items,published[0][1]);
    expect(applied[0].usage).toEqual({inputTokens:90,outputTokens:5});
    expect(dshClient.patch(applied,published[0][1]).map(i=>i.id)).toEqual(["m-2"]);
  });

  it("only accepts the v2 method allowlist", () => {
    const id = "abcdefgh1234";
    expect(request({type:"dsh.prompt",id,body:{}})).toBeUndefined();
    expect(request(dshClient.request("admin/anything",{},id))).toBeUndefined();
    expect(request(dshClient.request("session/history",{},id))).toEqual({type:"session/history",id,body:{}});
    const ack = {type:"ack",id,body:{ok:true}};
    expect(dshClient.parse(response(ack))).toEqual(ack);
    expect(()=>dshClient.parse(ack)).toThrow();
  });
});
