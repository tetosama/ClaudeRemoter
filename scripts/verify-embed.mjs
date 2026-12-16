import { browserOptions } from "./browser-options.mjs";
import { chromium } from "@playwright/test";
import { join } from "node:path";
import assert from "node:assert/strict";

// Exercise the release files without a server, user credentials or a real session.
export async function verify(out) {
  const browser = await chromium.launch(browserOptions());
  try {
    const page = await browser.newPage({viewport:{width:390,height:740}});
    page.setDefaultTimeout(6000);
    const unexpected = [];
    page.on("pageerror",e=>unexpected.push(e.message));
    page.on("websocket",()=>unexpected.push("websocket"));
    await page.route("**/*",route=>{
      const url = new URL(route.request().url());
      if (url.origin === "http://127.0.0.1" && url.pathname === "/")
        return route.fulfill({contentType:"text/html",body:'<div id="app" style="height:680px"></div>'});
      if (url.origin === "http://127.0.0.1" && ["/remoter.js","/remoter.css"].includes(url.pathname))
        return route.fulfill({path:join(out,url.pathname.slice(1))});
      unexpected.push(url.pathname);
      return route.abort();
    });
    await page.goto("http://127.0.0.1/");
    await page.evaluate(async()=>{
      const view = await import("/remoter.js");
      if (view.apiMajor !== 2) throw Error("Unsupported API");
      const root = document.getElementById("app").attachShadow({mode:"open"});
      root.innerHTML='<link rel="stylesheet" href="/remoter.css"><div style="height:100%"></div>';
      const listeners = new Set();
      const calls = [];
      let snap = {id:"one",title:"Test",model:"Fixture",workspace:"Local",state:"idle",connection:"online",
        busy:false,stopping:false,hasMore:true,loadingOlder:false,capabilities:{send:true,stop:true,decide:true},
        messages:Array.from({length:80},(_,i)=>({id:String(i),role:i%2?"assistant":"user",blocks:[{type:"text",text:"Sample "+i}]}))};
      snap.messages.push({id:"table",role:"assistant",blocks:[{type:"text",text:[
        "| Directory | Size | Description | Status |",
        "| --- | --- | --- | --- |",
        "| `tor/`、`tor3/` | 17 MB | Tor 数据目录与配置 | Idle |",
        "| `/project/archive/another-long-directory-name/workspace/backups/` | 124.5 MB | 下面是一段较长的说明文字 | Done |",
      ].join("\n")}]});
      const patch = changes => {snap={...snap,...changes};for (const f of listeners) f()};
      const instance = view.mountRemoter(root.lastChild,{theme:"light",locale:"zh",adapter:{
        getSnapshot:()=>snap,subscribe:f=>{listeners.add(f);return ()=>listeners.delete(f)},
        send:text=>{calls.push(text);patch({state:"running"});return true},
        interrupt:()=>{calls.push("stop");patch({stopping:true})},
        loadOlder:()=>snap.hasMore && patch({hasMore:false,messages:[{id:"old",role:"user",blocks:[{type:"text",text:"Older"}]},...snap.messages]}),
        decide:(id,d)=>calls.push(d)
      }});
      window.fixture={patch,instance,calls,listeners};
    });
    const input = page.locator("textarea");
    const layout = await page.locator(".table-wrap").evaluate(wrap => {
      const lines = el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      };
      const transcript = wrap.closest(".transcript");
      return {
        lines: [...wrap.querySelectorAll("tbody tr:first-child code, td:nth-child(2)")].map(lines),
        longPathWraps: lines(wrap.querySelector("tbody tr:last-child code")) > 1,
        scrolls: wrap.scrollWidth > wrap.clientWidth,
        contained: transcript.scrollWidth === transcript.clientWidth,
      };
    });
    assert.deepEqual(layout, {lines:[1,1,1,1], longPathWraps:true, scrolls:true, contained:true});
    // A narrow desktop window still sends. Switching to touch must preserve the draft.
    const cdp = await page.context().newCDPSession(page);
    const shortcut = page.locator(".disclaimer");
    await shortcut.waitFor();
    assert.equal(await input.getAttribute("enterkeyhint"), "send");
    await input.fill("第一行");
    await input.press("Shift+Enter");
    assert.equal(await input.inputValue(), "第一行\n");
    await cdp.send("Emulation.setTouchEmulationEnabled", {enabled:true});
    await shortcut.waitFor({state:"hidden"});
    assert.equal(await input.getAttribute("enterkeyhint"), "enter");
    await input.press("Enter");
    assert.equal(await input.inputValue(), "第一行\n\n");
    assert.deepEqual(await page.evaluate(()=>window.fixture.calls),[]);
    await page.evaluate(()=>window.fixture.patch({connection:"offline"}));
    await shortcut.waitFor();
    assert.match(await shortcut.textContent(), /同步/);
    await page.evaluate(()=>window.fixture.patch({connection:"online"}));
    await cdp.send("Emulation.setTouchEmulationEnabled", {enabled:false});
    await cdp.detach();
    await page.getByText(/回车发送/).waitFor();
    await input.fill("中文输入");
    // Hosts can share their palette with the session without changing the standalone app.
    await page.addStyleTag({content:`
      #app { --text: #312819; --border-subtle: rgba(23, 22, 20, 0.1); }
      #app::part(session) { background: transparent; --text: inherit; }
    `});
    const session = page.locator('[part~="session"]');
    const colors = () => session.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]);
    assert.deepEqual(await colors(), ["rgba(0, 0, 0, 0)", "rgb(49, 40, 25)"]);
    const divider = () => page.locator(".chat-header").evaluate(el => getComputedStyle(el).borderBottomColor);
    assert.equal(await divider(), "rgba(23, 22, 20, 0.1)");
    await page.locator("#app").evaluate(el => el.style.setProperty("--border-subtle", "rgba(244, 239, 228, 0.1)"));
    assert.equal(await divider(), "rgba(244, 239, 228, 0.1)");
    await input.dispatchEvent("compositionstart");
    await input.press("Enter");
    await input.dispatchEvent("compositionend");
    assert.deepEqual(await page.evaluate(()=>window.fixture.calls),[]);
    await input.fill("继续");
    await page.getByRole("button",{name:"发送",exact:true}).click();
    await page.getByLabel("停止",{exact:true}).click();
    await page.getByLabel("停止中").waitFor();
    await page.evaluate(()=>window.fixture.patch({stopping:false,hasMore:true,messages:[
      {id:"m-1",role:"assistant",blocks:[{type:"thinking",text:"Summary"}]},
      {id:"m-2",role:"assistant",blocks:[{type:"tool_use",toolName:"Bash",command:"echo test",toolUseId:"a"}]},
      {id:"m-3",role:"assistant",blocks:[{type:"tool_result",text:"test",toolUseId:"a"}]},
    ]}));
    const steps = page.locator(".column > [data-step]");
    await steps.last().waitFor();
    const gaps = await steps.evaluateAll(rows => rows.slice(1).map((row,i) =>
      row.getBoundingClientRect().top - rows[i].getBoundingClientRect().bottom));
    assert.equal(gaps.length, 2);
    assert(gaps.every(gap => gap >= 4 && gap <= 12));
    await page.evaluate(()=>window.fixture.patch({stopping:false,state:"waiting_approval",approval:{
      id:"a",tool:"Test",summary:"Review",digest:"abc",expiresAt:Date.now()-1,state:"expired"}}));
    await page.getByText("审批已过期").waitFor();
    assert(await page.getByText("允许一次").isDisabled());
    await page.evaluate(()=>window.fixture.patch({state:"idle",connection:"offline",approval:undefined}));
    await page.getByText("离线",{exact:true}).waitFor();
    assert(await input.isDisabled());
    await page.evaluate(()=>{window.fixture.patch({connection:"online"});window.fixture.instance.update({theme:"dark",locale:"en"})});
    await page.locator("#app").evaluate(el => el.style.setProperty("--text", "#f5f2eb"));
    assert.deepEqual(await colors(), ["rgba(0, 0, 0, 0)", "rgb(245, 242, 235)"]);
    // A scroll triggered by the layout change can request the older page before the click.
    const older = page.getByText("Older",{exact:true});
    const load = page.getByText("Load earlier messages");
    await load.or(older).first().waitFor();
    if (!await older.count()) await load.evaluate(button => button.click()).catch(async error => {
      if (!await older.count()) throw error;
    });
    await page.getByText("Older",{exact:true}).waitFor();
    await input.fill("Desktop");
    await input.press("Enter");
    await page.getByLabel("Stop", {exact:true}).waitFor();
    await page.evaluate(()=>{
      window.fixture.patch({state:"idle"});
      window.fixture.instance.update({theme:"dark",locale:"en",enterSends:false});
    });
    await page.getByText(/Ctrl.*Enter to send/).waitFor();
    await input.fill("Preference");
    await input.press("Enter");
    assert.equal(await input.inputValue(), "Preference\n");
    await input.press("Control+Enter");
    const state=await page.evaluate(()=>{
      const {instance,listeners,calls}=window.fixture;
      instance.dispose();instance.dispose();
      return {n:listeners.size,calls};
    });
    assert.deepEqual(state,{n:0,calls:["继续","stop","Desktop","Preference\n"]});
    const command = "echo " + "long-path/".repeat(40) + "\n  " + "x".repeat(320);
    await page.evaluate(async (command) => {
      const view = await import("/remoter.js");
      const root = document.getElementById("app").shadowRoot;
      const snapshot = {
        id:"dsh-one", title:"Test", model:"test", workspace:"Demo", state:"idle", connection:"online",
        busy:false, stopping:false, hasMore:false, loadingOlder:false, capabilities:{send:true,stop:true,decide:true},
        messages:[
          {id:"m-1",role:"user",blocks:[{type:"text",text:"Test"}]},
          {id:"m-2",role:"assistant",blocks:[{type:"text",text:"No usage"}]},
          {id:"m-3",role:"assistant",blocks:[{type:"thinking",text:"",durationMs:1200},
            {type:"thinking",text:"Display text",more:"example"},
            {type:"tool_use",toolName:"Bash",command,status:"completed"},{type:"text",text:"Done"}],
            usage:{inputTokens:11290,outputTokens:108,cacheReadTokens:10240,cacheWriteTokens:1024}},
        ], dsh:{revision:1, changes:1, grants:["view","prompt","abort","create"]},
      };
      const calls = [];
      const instance = view.mountRemoter(root.lastChild,{theme:"light",locale:"en",adapter:{
        getSnapshot:()=>snapshot, subscribe:()=>()=>{}, send:()=>false, loadOlder(){}, interrupt(){}, decide(){},
        native:async(action, args)=>{
          if (action === "detail" && args.cursor === "example")
            return {part:"Wrong answer",more:false,thinking:{part:" continued",more:false}};
          if (action === "describe") return {
            model:"test", effort:"low", uploads:true, live:true, preset:"read",
            models:[{id:"test",efforts:["low","high"],images:true}],
            directAuto:true, stats:{ turns:1, steps:2, decodeTokens:292, decodeMs:1000,
              inputTokens:22000, outputTokens:1000, cacheReadTokens:20900, used:2000, window:100000 },
            presets:[{value:"read",name:"Read only"},{value:"auto",name:"Auto"}], jobs:[
              {label:"Test job",id:"job1",status:"running"},
              {label:"Long label ".repeat(16),id:"job2",status:"completed"},
            ],
            question:{id:"q",items:[{id:"i",text:"Pick a color",choices:["Red","Blue"],multiple:false}]},
          };
          calls.push({action,args});
          return {};
        },
      }});
      window.fixture = {instance,calls};
    }, command);
    const process = page.locator(".turn-process");
    const tool = process.locator(".tool-card");
    await process.locator(":scope > summary").click();
    const body = tool.locator("pre");
    await tool.waitFor();
    const status = process.locator(".thinking-status");
    assert.match(await status.innerText(), /Thinking.*1\.2s/);
    assert.equal(await process.locator("details.thinking").count(),1);
    const thought = process.locator("details.thinking");
    await thought.locator("summary").click();
    await thought.getByRole("button",{name:"Show more"}).click();
    await thought.getByText("Display text continued",{exact:true}).waitFor();
    await thought.locator("summary").click();
    console.log("PASS Thinking expansion, paging and non-interactive empty status");
    for (const width of [390, 320, 1280]) {
      await page.setViewportSize({width, height:740});
      const layout = await tool.evaluate(card => {
        const transcript = card.closest(".transcript");
        const text = card.querySelector("pre");
        return {
          contained: [card, card.parentElement, transcript].every(el => el.scrollWidth <= el.clientWidth + 1),
          wrapped: !!text && text.scrollWidth <= text.clientWidth + 1 &&
            text.scrollHeight > 3 * parseFloat(getComputedStyle(text).lineHeight),
        };
      });
      assert.deepEqual(layout, {contained:true, wrapped:true}, "Command at " + width + "px");
      assert.equal(await body.textContent(), command);
    }
    await page.setViewportSize({width:390,height:740});
    await tool.locator("summary").click();
    assert.equal(await body.isVisible(), false);
    await tool.locator("summary").click();
    assert.equal(await body.isVisible(), true);
    await process.locator(":scope > summary").click();
    console.log("PASS Worked command wrapping, whitespace and folding at 320, 390 and 1280px");
    const effort = page.locator(".composer-effort select");
    await effort.waitFor();
    assert.equal(await effort.inputValue(),"low");
    assert.equal(await page.locator(".composer-mode select").inputValue(),"read");
    assert.equal(await page.locator("input[type=file]").count(),1);
    const tokens = page.locator(".message.assistant .fork-button + .reply-tokens");
    assert.equal(await page.locator(".reply-tokens").count(), 1);
    assert.equal(await tokens.textContent(), "11,398 tok");
    assert.equal(await tokens.getAttribute("title"), "Input 11,290 · Output 108 · Cache read 10,240 · Cache write 1,024");
    const readings = await page.locator(".dsh-stats > span").allTextContents();
    assert.deepEqual(readings, ["1 turns 2 steps · 292 tok/s","23K tok · Cache hit 95%","2%"]);
    await page.locator(".composer-mode select").selectOption("auto");
    await effort.selectOption("high");
    await page.getByRole("radio",{name:"Blue"}).check();
    await page.getByRole("button",{name:"Answer",exact:true}).click();
    const toggle = page.getByRole("button",{name:"Background tasks (2)"});
    const tray = page.locator(".dsh-jobs-panel.glass-surface");
    const jobs = tray.locator("ul");
    assert.equal(await toggle.locator(".dsh-job-count").textContent(), "2");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({width,height:740});
      const composer = page.locator(".composer");
      const before = await composer.boundingBox();
      const button = await toggle.boundingBox();
      const stats = await page.locator(".dsh-stats").boundingBox();
      assert(button.x >= stats.x + stats.width - 1 && button.y < stats.y + stats.height);
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      await toggle.click();
      await jobs.waitFor();
      const panel = await tray.boundingBox();
      assert(panel.y >= 0 && panel.y + panel.height <= button.y);
      assert(panel.x >= 0 && panel.x + panel.width <= width);
      assert.deepEqual(await composer.boundingBox(), before);
      assert.equal(await jobs.evaluate(el => el.scrollWidth === el.clientWidth), true);
      await page.keyboard.press("Escape");
      await tray.waitFor({state:"hidden"});
      assert(await toggle.evaluate(el => el.matches(":focus")));
    }
    await toggle.click();
    await input.click();
    await tray.waitFor({state:"hidden"});
    await toggle.click();
    assert.equal(await tray.locator("button").count(), 1);
    const radius = el => getComputedStyle(el).borderRadius;
    assert.equal(await tray.evaluate(radius), await page.locator(".composer").evaluate(radius));
    await tray.getByRole("button", {name:"Stop task Test job"}).click();
    assert.deepEqual(await page.evaluate(()=>window.fixture.calls),[
      {action:"preset",args:{preset:"auto"}},
      {action:"model",args:{model:"test",effort:"high"}},
      {action:"answer",args:{question:"q",answers:[{selected:[1],custom:""}]}},
      {action:"kill",args:{job:"job1"}},
    ]);
    await page.evaluate(()=>window.fixture.instance.dispose());
    console.log("PASS DSH model, effort, permission, attachment, question and job controls");
    assert.deepEqual(unexpected,[]);
    console.log("PASS API 2 mobile, IME, history, stop, expired approval, offline, update and disposal");
  } finally { await browser.close() }
}
