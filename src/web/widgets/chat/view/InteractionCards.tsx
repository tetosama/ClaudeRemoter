// Cards that collect the user's answers to questions and permission decisions mid-turn.
import { useState } from "react";
import { MessageCircleQuestion, ShieldAlert } from "lucide-react";
import { pretty } from "@/shared/lib/format";
import { useGlass } from "@/shared/ui/glass";
import type { QuestionDto } from "@shared/protocol";

// Collect answers to the questions Claude asked before the turn continues.
export function QuestionCard({ value, onSubmit }: { value: { interactionId: string; questions: QuestionDto[] }; onSubmit: (answers: Record<string, string[]>) => void }) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const glass = useGlass<HTMLElement>("card");
  const [custom, setCustom] = useState<Record<string, string>>( {} );
  // Select or deselect one option, honouring each question's multi-select behavior.
  const toggle = (question: QuestionDto, label: string) =>setAnswers((current) => {
    const selected = current[question.question] || [];
    return { ...current, [question.question]: question.multiSelect ? selected.includes(label) ? selected.filter((item) => item !== label) : [...selected, label] : [label] };
  });
  // Merge custom answers into the selection and submit everything.
  const submit = () => {
    const merged = { ...answers };
    for (const question of value.questions) {
      const other = custom[question.question]?.trim();
      if (!other) continue;
      merged[question.question] = question.multiSelect
        ? [...(merged[question.question] || []), other]
        : [other];
    }
    onSubmit(merged);
  };
  return <section className="interaction-card question-card glass-surface" ref={glass}><div className="interaction-title"><span><MessageCircleQuestion size={16} /></span><div><strong>Claude needs your choice</strong><p>The turn resumes where it paused after you answer</p></div></div>
    {value.questions.map((question) => <fieldset key={question.question}><legend><small>{question.header}</small>{question.question}</legend>
      <div className="option-grid">{question.options.map((option) => <button type="button" key={option.label}
        className={(answers[question.question] || []).includes(option.label) ? "selected" : ""} onClick={() => toggle(question, option.label)}>
        <strong>{option.label}</strong><span>{option.description}</span></button>)}</div>
      <input className="input" placeholder="Other answer (optional)" value={custom[question.question] || ""} onChange={(event) => setCustom((current) => ({ ...current, [question.question]: event.target.value }))} />
    </fieldset>)}
    <div className="decision-row"><button className="btn primary" onClick={submit}>Submit answer</button></div>
  </section>;
}

// Show the pending tool call and collect the allow or deny decision.
export function PermissionCard({ value, onDecision, review }: {
  review?: { title: string; summary: string; digest: string; allow: string; deny: string; disabled: boolean }; value: { toolName: string; input: unknown }; onDecision: (decision: "allow" | "deny", message?: string) => void }) {
  const [message, setMessage] = useState("");
  const glass = useGlass<HTMLElement>("card");
  return <section className="interaction-card permission-card glass-surface" ref={glass}><div className="interaction-title"><span className="warn"><ShieldAlert size={16} /></span><div><strong>{review?.title ?? "Waiting for tool permission"}</strong><p>{review ? value.toolName : "Claude wants to run " + value.toolName}</p></div></div>
    {review ? <><p>{review.summary}</p><pre>{review.digest}</pre></> : <><pre>{pretty(value.input)}</pre><input className="input" value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Denial reason or alternative (optional)" /></>}
    <div className="decision-row"><button className="btn danger" disabled={review?.disabled} onClick={() => onDecision("deny", message)}>{review?.deny ?? "Deny"}</button><button className="btn primary" disabled={review && (review.disabled || !review.summary.trim())} onClick={() => onDecision("allow")}>{review?.allow ?? "Allow once"}</button></div>
  </section>;
}
