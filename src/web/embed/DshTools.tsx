import { useEffect, useId, useRef, useState } from "react";
import { ChevronUp, Database, FileText, Gauge, Layers, Square, X } from "lucide-react";
import { ComposerTools } from "../widgets/chat/view/ComposerTools";
import type { Adapter, Snapshot } from "./contract";

type Question = { id: string; items: { id: string; text: string; choices: string[]; multiple: boolean }[] };
type Stats = {
  turns?: number; steps?: number; decodeTokens?: number; decodeMs?: number;
  inputTokens?: number; cacheReadTokens?: number; outputTokens?: number;
  used?: number; window?: number;
};

function tokenCount(n: number) {
  if (n < 1000) return String(n);
  const scaled = n < 1e6 ? n / 1000 : n / 1e6;
  return (scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10) + (n < 1e6 ? "K" : "M");
}

function cachePercent(read: number, input: number) {
  if (read === input) return "100";
  const percent = read / input * 100;
  // A partial hit must never round up to a full hit.
  for (let digits = 0; digits < 15; digits++) {
    const text = percent.toFixed(digits);
    if (Number(text) < 100) return text;
  }
  return "<100";
}

function SessionStats({ stats, zh }: {stats: Stats; zh: boolean}) {
  const {turns, steps, decodeTokens, decodeMs, inputTokens, outputTokens, cacheReadTokens, used, window} = stats;
  const speed = decodeMs && decodeTokens != null ? decodeTokens * 1000 / decodeMs : null;
  const total = (inputTokens ?? 0) + (outputTokens ?? 0);
  const hit = inputTokens && cacheReadTokens != null ? cachePercent(cacheReadTokens, inputTokens) : null;
  const percent = window && used != null ? Math.min(100, Math.round(100 * used / window)) : null;
  if (!steps && !total && percent == null) return null;
  const context = (zh ? "上下文用量" : "Context used") + " · " + used + " / " + window;
  return <div className="dsh-stats" role="group" aria-label={zh ? "会话统计" : "Session statistics"}>
    {!!steps && turns != null && <span><Gauge size={14} aria-hidden/>
      {zh ? turns + " 轮 " + steps + " 步" : turns + " turns " + steps + " steps"}
      {speed != null && " · " + (speed >= 10 ? Math.round(speed) : Math.round(speed * 10) / 10) + " tok/s"}</span>}
    {total > 0 && <span title={total.toLocaleString() + " tokens"}><Database size={14} aria-hidden/>
      {tokenCount(total)} tok{hit != null && (zh ? " · 缓存命中 " : " · Cache hit ") + hit + "%"}</span>}
    {percent != null && <span title={context} aria-label={context}>
      <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <circle cx="7" cy="7" r="5.5" opacity=".24"/>
        <circle cx="7" cy="7" r="5.5" pathLength="100" strokeDasharray={percent + " 100"} transform="rotate(-90 7 7)"/>
      </svg>{percent}%</span>}
  </div>;
}

interface Info {
  directAuto?: boolean; stats?: Stats;
  model: string; effort: string; preset: string; live: boolean; uploads: boolean;
  models: { id: string; efforts: string[]; images: boolean }[];
  presets: { value: string; name: string; description: string }[];
  jobs: { id: string; label: string; status: string }[];
  question?: Question;
}
type Upload = { id: string; file: File; preview?: string };
const cap = 8 * 1024 * 1024;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function jobStatus(status: string, zh: boolean) {
  switch (status) {
    case "running": return zh ? "运行中" : "Running";
    case "stopping": return zh ? "停止中" : "Stopping";
    case "completed": return zh ? "已完成" : "Completed";
    case "killed": return zh ? "已停止" : "Stopped";
    case "failed": return zh ? "失败" : "Failed";
    default: return status;
  }
}

function BackgroundJobs({ jobs, zh, disabled, onStop }: {
  jobs: Info["jobs"]; zh: boolean; disabled: boolean; onStop?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const title = zh ? "后台任务" : "Background tasks";
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (container.current && !event.composedPath().includes(container.current)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus({preventScroll:true});
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return <div className="dsh-jobs" ref={container}>
    <button type="button" className="dsh-jobs-toggle" ref={trigger}
      aria-expanded={open} aria-controls={open ? panelId : undefined}
      aria-label={title + " (" + jobs.length + ")"} title={title} onClick={() => setOpen(value => !value)}>
      <Layers size={14} aria-hidden /><span className="dsh-jobs-title">{title}</span>
      <span className="dsh-job-count">{jobs.length}</span>
      <ChevronUp size={13} className="tasks-chevron" aria-hidden />
    </button>
    {open && <div id={panelId} className="dsh-jobs-panel glass-surface">
      <div className="dsh-jobs-heading">{title}</div>
      <ul className="scroll" aria-label={title}>
        {jobs.map(job => <li key={job.id}>
          <span className="dsh-job-status" data-job-status={job.status}>{jobStatus(job.status, zh)}</span>
          <span className="dsh-job-label">{job.label || job.id}</span>
          {job.status === "running" && onStop && <button type="button" className="dsh-job-stop"
            disabled={disabled} onClick={() => onStop(job.id)}
            aria-label={(zh ? "停止任务 " : "Stop task ") + (job.label || job.id)}>
            <Square size={9} fill="currentColor" aria-hidden />{zh ? "停止" : "Stop"}
          </button>}
        </li>)}
      </ul>
    </div>}
  </div>;
}

function QuestionForm({ question, zh, disabled, answer }: {
  question: Question; zh: boolean; disabled: boolean; answer: (result: object[]) => void;
}) {
  return <form className="dsh-question" onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    answer(question.items.map((_, i) => ({
      selected: data.getAll("q" + i).map(Number), custom: String(data.get("c" + i) || "").trim(),
    })));
  }}>
    {question.items.map((item, i) => <fieldset key={item.id} disabled={disabled}>
      <legend>{item.text}</legend>
      {item.choices.map((label, j) => <label key={j}>
        <input name={"q"+i} type={item.multiple ? "checkbox" : "radio"} value={j} />{label}
      </label>)}
      <input name={"c"+i} maxLength={4096} aria-label={item.text} placeholder={zh ? "其他回答" : "Your answer"} />
    </fieldset>)}
    <button disabled={disabled} type="submit">{zh ? "回答" : "Answer"}</button>
  </form>;
}

export function useDshTools(adapter: Adapter, s: Snapshot, zh: boolean, canSend: boolean) {
  const [info, setInfo] = useState<Info>();
  const [notice, setNotice] = useState("");
  const [operation, setOperation] = useState("");
  const [files, setFiles] = useState<Upload[]>([]);
  const [progress, setProgress] = useState("");
  const [retry, setRetry] = useState<File[]>([]);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(true);
  const upload = useRef<AbortController | null>(null);
  const staged = useRef<Upload[]>([]);
  const native = adapter.native;
  const enabled = !!s.dsh && s.connection === "online" && !!native;
  const can = (permission: string) => !!s.dsh?.grants.includes(permission);
  const invalid = zh ? "请求失败，请检查当前会话和连接。" : "Request failed. Check this session and the connection.";
  const explain = (e: unknown) => {
    const code = e instanceof Error ? e.message : "";
    const errors: Record<string, string> = {
      revision_conflict: zh ? "会话已变化，请核对后再操作。" : "Session changed. Review it before retrying.",
      offline: zh ? "连接中断，等待重新同步。" : "Disconnected. Waiting for sync.",
      denied: zh ? "本机未确认或已拒绝。" : "The PC declined or did not confirm.",
      invalid_request: zh ? "请检查输入和文件格式。" : "Check the input and file format.",
      outcome_unknown: zh ? "结果未确认，请先核对会话。" : "Result unknown. Check the session first.",
      image_unsupported: zh ? "请先选择支持图片的模型。" : "Choose a model that accepts images first.",
      model_unavailable: zh ? "模型或推理强度不可用。" : "Model or reasoning effort unavailable.",
      upload_failed: zh ? "附件未就绪或已过期，请重新上传。" : "Attachment unavailable or expired. Upload it again.",
      oversized: zh ? "单个文件不能超过 8 MiB。" : "Each file must be at most 8 MiB.",
    };
    return errors[code] ?? invalid;
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      upload.current?.abort();
      for (const item of staged.current) if (item.preview) URL.revokeObjectURL(item.preview);
    };
  }, []);
  useEffect(() => {
    if (!native || !enabled) return;
    let stale = false;
    const timer = setTimeout(() => {
      void native("describe", {}).then(value => {
        if (!stale) setInfo(value as Info);
      }).catch(e => { if (!stale) setNotice(explain(e)); });
    }, 100);
    return () => { stale = true; clearTimeout(timer); };
  }, [adapter, enabled, s.dsh?.changes, s.dsh?.revision, refresh]);

  const run = async (action: string, args: Record<string, unknown>) => {
    if (!native || !enabled || operation) return false;
    setOperation(action === "preset" && args.preset === "auto" && info?.directAuto ? "auto" : action);
    setNotice("");
    try { await native(action, args); return true; }
    catch (e) { setNotice(explain(e)); return false; }
    finally { setOperation(""); setRefresh(x => x + 1); }
  };
  const selected = s.model || info?.model || "";
  const model = info?.models.find(m => m.id === selected);
  const sendFiles = async (batch: File[]) => {
    if (!native || upload.current || !batch.length) return;
    const ac = new AbortController();
    upload.current = ac;
    setRetry([]);
    setNotice("");
    let current = "";
    let i = 0;
    try {
      for (; i < batch.length; i++) {
        const file = batch[i];
        if (!file.size || file.size > cap) throw Error("oversized");
        if (file.type.startsWith("image/") && !model?.images) throw Error("image_unsupported");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
        ac.signal.throwIfAborted();
        const init = await native("upload", { op: "start", name: file.name, mime: file.type, size: file.size, digest }) as {id:string; offset:number};
        if (staged.current.some(item => item.id === init.id)) continue;
        current = init.id;
        let offset = init.offset;
        while (offset < bytes.length) {
          setProgress(file.name + " · " + Math.round(100 * offset / file.size) + "%");
          // Leave room in the hub's per-tab token bucket for approvals and stop.
          await sleep(160);
          ac.signal.throwIfAborted();
          const end = Math.min(bytes.length, offset + 65536);
          let binary = "";
          for (let j = offset; j < end; j += 8192) binary += String.fromCharCode(...bytes.subarray(j, Math.min(j + 8192, end)));
          const response = await native("upload", { op:"chunk", id: current, offset, data: btoa(binary) }) as {offset:number};
          if (response.offset !== end) throw Error("upload_failed");
          offset = end;
        }
        ac.signal.throwIfAborted();
        const preview = /^image\/(png|webp|jpeg|gif)$/.test(file.type) ? URL.createObjectURL(file) : undefined;
        staged.current = [...staged.current, { id: current, file, preview }];
        setFiles(staged.current);
        current = "";
      }
    } catch (e) {
      if (ac.signal.aborted) {
        if (current) void native("upload", { op:"cancel", id:current }).catch(() => {});
      } else {
        setNotice(explain(e));
        setRetry(batch.slice(i));
      }
    } finally {
      upload.current = null;
      if (mounted.current) setProgress("");
    }
  };
  function remove(item: Upload) {
    if (item.preview) URL.revokeObjectURL(item.preview);
    staged.current = staged.current.filter(x => x !== item);
    setFiles(staged.current);
    void native?.("upload", { op:"cancel", id:item.id }).catch(() => {});
  }
  const submit = async (text: string) => {
    const ok = await run("send", { text, files: files.map(x => x.id) });
    if (ok) {
      for (const item of files) if (item.preview) URL.revokeObjectURL(item.preview);
      setFiles([]);
      staged.current = [];
    }
    return ok;
  };
  const locked = !enabled || !canSend || !!progress || !!operation;
  const controls = info && s.dsh && <ComposerTools zh={zh} disabled={locked} uploading={!!progress}
    upload={info.uploads ? list => { if (!list.length) return; setProgress(zh ? "准备中" : "Preparing"); void sendFiles([...list]); } : undefined}
    model={selected} models={info.models.map(m => m.id)} chooseModel={id => void run("model", { model:id, effort:"" })}
    mode={info.preset} modes={info.presets.map(p => ({value:p.value,label:p.name,description:p.description}))}
    chooseMode={preset => {
      const option = info.presets.find(p => p.value === preset);
      if (option?.value === "auto" && info.directAuto) {
        void run("preset", { preset });
        return;
      }
      if (option && window.confirm([option.name, option.description,
        zh ? "继续后需在 Harness 本机设置中确认。" : "Confirm this change in Harness settings on the PC."].join("\n")))
        void run("preset", { preset });
    }}
    effort={info.effort} efforts={model?.efforts.length ? [{value:"",label:zh ? "默认" : "Default"},
      ...model.efforts.map(value => ({value,label:value}))] : []}
    chooseEffort={effort => void run("model", { model:selected, effort })} />;
  const attachments = files.length > 0 && <div className="upload-chips">{files.map(item =>
    <div className="upload-chip" key={item.id}>{item.preview ? <img src={item.preview} alt="" /> : <FileText size={15}/>}
      <span>{item.file.name}</span><button disabled={!!operation} aria-label={(zh ? "移除 " : "Remove ") + item.file.name} onClick={() => remove(item)}><X size={14}/></button>
    </div>)}</div>;
  const notices = s.dsh && <>
    <div className="dsh-notices">
      {operation === "preset" && <p role="status">{zh ? "请在 Harness 设置的远程控制区域确认。" : "Confirm under Remote control in Harness settings."}</p>}
      {notice && <p role="alert">{notice} <button onClick={() => { setNotice("");setRefresh(x => x+1); if (retry.length) void sendFiles(retry); }}>{zh ? "重试" : "Retry"}</button></p>}
      {progress && <p role="status">{progress} <button onClick={() => upload.current?.abort()}>{zh ? "取消" : "Cancel"}</button></p>}
      {info?.question && <QuestionForm key={info.question.id} zh={zh} question={info.question}
        disabled={!enabled || !can("prompt") || !!operation} answer={answers => void run("answer",{ question:info.question!.id, answers })} />}
    </div>
    <div className="dsh-bar">
      {enabled && info?.stats && <SessionStats stats={info.stats} zh={zh} />}
      {!!info?.jobs.length && <BackgroundJobs key={s.id} jobs={info.jobs} zh={zh} disabled={!enabled || !!operation}
        onStop={can("abort") ? job => void run("kill", {job}) : undefined} />}
    </div>
  </>;
  const fork = enabled && can("create") && !s.busy && !operation ? (id: string) => {
    const match = /^m-(\d+)$/.exec(id);
    if (match && window.confirm(zh ? "从这条消息创建分支会话？" : "Fork a session from this message?"))
      void run("fork", {at:Number(match[1])});
  } : undefined;
  return { controls, notices, attachments, submit, fork, busy:!!operation || !!progress, hasUploads:files.length > 0 };
}
