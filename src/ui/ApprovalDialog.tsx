import { useEffect, useRef } from "react";
import type { ApprovalPrompt } from "../agent/prompt";

const LABEL: Record<string, string> = {
  write_file: "경로",
  run_shell: "명령",
  read_file: "경로",
  list_dir: "경로",
};

export function ApprovalDialog({ prompt, onDecide }: { prompt: ApprovalPrompt; onDecide: (allowed: boolean) => void }) {
  const denyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    denyRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onDecide(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDecide, prompt]);

  return (
    <div className="scrim" onMouseDown={() => onDecide(false)}>
      <section
        className="dialog approval"
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <p className="eyebrow">승인 필요</p>
        <h2 id="approval-title">이 작업을 실행할까요?</h2>
        <p className="tool-name">{prompt.tool}</p>
        <label>
          {LABEL[prompt.tool] ?? "대상"}
          <pre>{prompt.display}</pre>
        </label>
        {prompt.preview ? (
          <label>
            미리보기
            <pre className="preview">{prompt.preview}</pre>
          </label>
        ) : null}
        <div className="dialog-actions">
          <button ref={denyRef} type="button" onClick={() => onDecide(false)}>
            거부
          </button>
          <button type="button" className="danger" onClick={() => onDecide(true)}>
            실행
          </button>
        </div>
      </section>
    </div>
  );
}
