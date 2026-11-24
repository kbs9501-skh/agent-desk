import type { SessionSummary } from "../types";

function formatWhen(timestamp: number): string {
  const delta = Date.now() - timestamp;
  if (delta < 60_000) return "방금";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}분 전`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}시간 전`;
  return new Date(timestamp).toLocaleDateString("ko-KR");
}

type Props = {
  sessions: SessionSummary[];
  activeId: string | null;
  running: boolean;
  updateNote: string | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onSettings: () => void;
  onUpdate: () => void;
};

export function Sidebar({ sessions, activeId, running, updateNote, onNew, onOpen, onDelete, onSettings, onUpdate }: Props) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="mark" aria-hidden="true">
          AD
        </span>
        <div>
          <strong>Agent Desk</strong>
          <p>사내 작업 데스크</p>
        </div>
      </div>
      <button className="new-task" type="button" onClick={onNew} disabled={running}>
        새 작업
      </button>
      <nav className="sessions" aria-label="세션">
        {sessions.map((session) => (
          <div key={session.id} className={session.id === activeId ? "session active" : "session"}>
            <button type="button" onClick={() => onOpen(session.id)} disabled={running}>
              <span>{session.title}</span>
              <small>{formatWhen(session.updatedAt)}</small>
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={`${session.title} 삭제`}
              onClick={() => onDelete(session.id)}
              disabled={running}
            >
              ×
            </button>
          </div>
        ))}
      </nav>
      <div className="sidebar-foot">
        {updateNote ? <p className="update-note">{updateNote}</p> : null}
        <button type="button" onClick={onUpdate}>
          업데이트 확인
        </button>
        <button type="button" onClick={onSettings}>
          설정
        </button>
      </div>
    </aside>
  );
}
