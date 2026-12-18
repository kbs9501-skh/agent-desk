import { ApprovalDialog } from "./ui/ApprovalDialog";
import { ChatPane } from "./ui/ChatPane";
import { ProgressPanel } from "./ui/ProgressPanel";
import { SettingsDialog } from "./ui/SettingsDialog";
import { Sidebar } from "./ui/Sidebar";
import { useDesk } from "./ui/useDesk";

export function App() {
  const desk = useDesk();

  if (!desk.desktop) {
    return (
      <div className="boot">
        <h1>Agent Desk</h1>
        <p>이 앱은 Windows 10/11 데스크톱에서 실행합니다.</p>
      </div>
    );
  }
  if (desk.loading || !desk.settings) {
    return (
      <div className="boot">
        <h1>Agent Desk</h1>
        <p>{desk.error ?? "작업 데스크를 준비하고 있습니다."}</p>
      </div>
    );
  }

  return (
    <div className="desk">
      <Sidebar
        sessions={desk.sessions}
        activeId={desk.activeId}
        running={desk.running}
        updateNote={desk.updateNote}
        onNew={() => void desk.newSession()}
        onOpen={(id) => void desk.openSession(id)}
        onDelete={(id) => void desk.removeSession(id)}
        onSettings={() => desk.setSettingsOpen(true)}
        onUpdate={() => void desk.checkUpdate()}
      />
      <ChatPane
        settings={desk.settings}
        hasKey={desk.hasKey}
        messages={desk.messages}
        draft={desk.draft}
        running={desk.running}
        error={desk.error}
        onDraft={desk.setDraft}
        onSend={() => void desk.send()}
        onStop={desk.stop}
        onSelectModel={(model) => void desk.selectModel(model)}
        onOpenSettings={() => desk.setSettingsOpen(true)}
        onDismissError={() => desk.setError(null)}
      />
      <ProgressPanel steps={desk.steps} />
      {desk.settingsOpen ? (
        <SettingsDialog
          settings={desk.settings}
          hasKey={desk.hasKey}
          onClose={() => desk.setSettingsOpen(false)}
          onSave={desk.saveSettings}
          onPickWorkspace={desk.pickWorkspace}
        />
      ) : null}
      {desk.approval ? <ApprovalDialog prompt={desk.approval} onDecide={desk.decide} /> : null}
    </div>
  );
}
