import type { ReactNode } from "react";
import { LoaderCircle, Paperclip } from "lucide-react";

type Option = { value: string; label: string; description?: string };
type Props = {
  zh?: boolean; disabled?: boolean; uploading?: boolean; upload?: (files: FileList) => void;
  model: string; models: readonly string[]; chooseModel: (id: string) => void;
  mode: string; modes: readonly Option[]; chooseMode: (id: string) => void;
  effort: string; efforts: readonly Option[]; chooseEffort: (id: string) => void;
};

// The engine supplies its own vocabulary and choices, including the absence of effort.
export function ComposerTools(p: Props) {
  const attach = p.zh ? "上传图片或文件" : "Upload images or files";
  const mode = p.zh ? "权限模式" : "Mode";
  return <>
    {p.upload && <label className="attach-button tool-btn" title={attach}>
      {p.uploading ? <LoaderCircle size={17} className="spin" /> : <Paperclip size={17} />}
      <input type="file" aria-label={attach} disabled={p.disabled || p.uploading} multiple onChange={event => {
        if (event.target.files) p.upload?.(event.target.files);
        event.currentTarget.value = "";
      }} />
    </label>}
    <div className="composer-session-controls">
      <PillSelect disabled={p.disabled} className="composer-model" label={p.zh ? "模型" : "Model"}
        value={p.model} display={p.model || (p.zh ? "选择模型" : "Model")} onChange={p.chooseModel}>
        {!p.models.includes(p.model) && <option disabled value={p.model}>{p.model || "—"}</option>}
        {p.models.map(value => <option key={value}>{value}</option>)}
      </PillSelect>
      {!!p.modes.length && <PillSelect disabled={p.disabled} className="composer-mode" label={mode} value={p.mode}
        display={p.modes.find(m => m.value === p.mode)?.label || p.mode || mode} onChange={p.chooseMode}>
        {!p.modes.some(m => m.value === p.mode) && <option disabled value={p.mode}>{p.mode || mode}</option>}
        {p.modes.map(m => <option key={m.value} value={m.value} title={m.description}>{m.label}</option>)}
      </PillSelect>}
      {!!p.efforts.length && <PillSelect disabled={p.disabled} className="composer-effort" label={p.zh ? "推理强度" : "Effort"}
        value={p.effort} display={p.efforts.find(e => e.value === p.effort)?.label} onChange={p.chooseEffort}>
        {p.efforts.map(e => <option key={e.value} value={e.value}>{e.label}</option>)}
      </PillSelect>}
    </div>
  </>;
}

// A select drawn as a pill that is exactly as wide as its current label (iOS has no field-sizing);
// the real select lies invisibly on top so taps still open the native picker.
export function PillSelect({ disabled, className, label, value, display, onChange, children }: {
  disabled?: boolean; className: string; label: string; value: string; display?: string; onChange: (value: string) => void; children: ReactNode;
}) {
  return <span className={`select-pill ${className}`} title={label}>
    <span className="select-pill-label">{display ?? value}</span>
    <select disabled={disabled} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>{children}</select>
  </span>;
}
