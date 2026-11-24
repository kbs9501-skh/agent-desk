import type { AgentStep, StepStatus } from "../types";

const STATUS_LABEL: Record<StepStatus, string> = {
  running: "진행",
  approval_pending: "승인 대기",
  done: "완료",
  denied: "거부",
  error: "오류",
};

export function ProgressPanel({ steps }: { steps: AgentStep[] }) {
  return (
    <aside className="progress" aria-label="진행">
      <header>
        <p className="eyebrow">진행</p>
        <h2>단계</h2>
      </header>
      {steps.length === 0 ? <p className="empty">아직 단계가 없습니다.</p> : null}
      <ol>
        {steps.map((step) => (
          <li key={step.id} className={`step ${step.status}`}>
            <div className="step-top">
              <strong>{step.title}</strong>
              <span>{STATUS_LABEL[step.status]}</span>
            </div>
            {step.detail ? <pre>{step.detail}</pre> : null}
          </li>
        ))}
      </ol>
    </aside>
  );
}
