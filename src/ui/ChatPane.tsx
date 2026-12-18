import { useEffect, useRef } from "react";
import type { LoopMessage, StoredSettings } from "../types";

type Props = {
  settings: StoredSettings | null;
  hasKey: boolean;
  messages: LoopMessage[];
  draft: string;
  running: boolean;
  error: string | null;
  onDraft: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onSelectModel: (model: string) => void;
  onOpenSettings: () => void;
  onDismissError: () => void;
};

export function ChatPane({
  settings,
  hasKey,
  messages,
  draft,
  running,
  error,
  onDraft,
  onSend,
  onStop,
  onSelectModel,
  onOpenSettings,
  onDismissError,
}: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, running]);

  const visible = messages.filter((message) => message.role === "user" || message.role === "assistant");

  return (
    <main className="chat">
      <header className="chat-bar">
        <div>
          <p className="eyebrow">작업</p>
          <h1>오늘 처리할 일</h1>
        </div>
        <label className="model-picker">
          모델
          <select
            value={settings?.selectedModel ?? ""}
            disabled={!settings || running}
            onChange={(event) => onSelectModel(event.target.value)}
          >
            {(settings?.models ?? []).map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>
      </header>
      {!hasKey ? (
        <button className="banner" type="button" onClick={onOpenSettings}>
          회사 프록시 주소와 API 키를 설정에 저장하세요. 키는 Windows 자격 증명 관리자에만 남습니다.
        </button>
      ) : null}
      {error ? (
        <div className="banner error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={onDismissError}>
            닫기
          </button>
        </div>
      ) : null}
      <div className="transcript" aria-live="polite">
        {visible.length === 0 ? (
          <p className="empty">
            작업 내용을 입력하면 에이전트가 파일을 읽고, 쓰기와 셸은 실행 전에 확인을 받습니다.
          </p>
        ) : (
          visible.map((message) => (
            <article key={message.id} className={`bubble ${message.role}`}>
              <span>{message.role === "user" ? "나" : "에이전트"}</span>
              <p>{message.content.trim() ? message.content : "도구를 호출했습니다."}</p>
            </article>
          ))
        )}
        <div ref={endRef} />
      </div>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        <textarea
          value={draft}
          placeholder="예: 작업 폴더의 회의록을 읽고 요약 파일을 작성해 줘"
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              onSend();
            }
          }}
        />
        <div className="composer-row">
          <p>{settings ? settings.workspaceDir : "작업 폴더 없음"}</p>
          {running ? (
            <button type="button" className="stop" onClick={onStop}>
              중지
            </button>
          ) : (
            <button type="submit" disabled={!draft.trim() || !settings}>
              보내기
            </button>
          )}
        </div>
      </form>
    </main>
  );
}
