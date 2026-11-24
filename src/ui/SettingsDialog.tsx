import { useState } from "react";
import type { SettingsDraft, StoredSettings } from "../types";

type Props = {
  settings: StoredSettings;
  hasKey: boolean;
  onClose: () => void;
  onSave: (draft: SettingsDraft) => Promise<void>;
  onPickWorkspace: () => Promise<string | null>;
};

export function SettingsDialog({ settings, hasKey, onClose, onSave, onPickWorkspace }: Props) {
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [modelsText, setModelsText] = useState(settings.models.join("\n"));
  const [selectedModel, setSelectedModel] = useState(settings.selectedModel);
  const [workspaceDir, setWorkspaceDir] = useState(settings.workspaceDir);
  const [updateEndpoint, setUpdateEndpoint] = useState(settings.updateEndpoint);
  const [maxSteps, setMaxSteps] = useState(settings.maxSteps);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function browse() {
    const picked = await onPickWorkspace();
    if (picked) setWorkspaceDir(picked);
  }

  async function submit() {
    const models = modelsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (!/^https?:\/\//.test(baseUrl.trim())) {
      setLocalError("베이스 URL은 http:// 또는 https:// 로 시작해야 합니다.");
      return;
    }
    if (models.length === 0) {
      setLocalError("모델 이름을 한 줄에 하나 입력하세요.");
      return;
    }
    if (!updateEndpoint.trim().startsWith("https://")) {
      setLocalError("업데이트 주소는 https:// 여야 합니다.");
      return;
    }
    const steps = Math.min(16, Math.max(1, Math.round(maxSteps)));
    setSaving(true);
    setLocalError(null);
    try {
      await onSave({
        baseUrl,
        models,
        selectedModel: models.includes(selectedModel) ? selectedModel : models[0],
        workspaceDir,
        updateEndpoint,
        maxSteps: steps,
        apiKey,
        clearApiKey,
      });
      setApiKey("");
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <section
        className="dialog settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <p className="eyebrow">설정</p>
        <h2 id="settings-title">연결</h2>
        <label>
          베이스 URL
          <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} spellCheck={false} />
        </label>
        <label>
          모델 목록
          <textarea value={modelsText} onChange={(event) => setModelsText(event.target.value)} spellCheck={false} />
        </label>
        <label>
          기본 모델
          <select value={selectedModel} onChange={(event) => setSelectedModel(event.target.value)}>
            {modelsText
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
              .map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
          </select>
        </label>
        <label>
          API 키
          <input
            type="password"
            value={apiKey}
            autoComplete="off"
            placeholder={hasKey ? "저장됨. 바꾸려면 새 키를 입력" : "회사 프록시 키"}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={clearApiKey} onChange={(event) => setClearApiKey(event.target.checked)} />
          저장된 키 삭제
        </label>
        <p className="hint">키는 디스크의 설정 파일에 쓰지 않고 Windows 자격 증명 관리자에 저장합니다.</p>
        <label>
          작업 폴더
          <span className="inline">
            <input value={workspaceDir} onChange={(event) => setWorkspaceDir(event.target.value)} spellCheck={false} />
            <button type="button" onClick={() => void browse()}>
              찾기
            </button>
          </span>
        </label>
        <label>
          업데이트 주소
          <input value={updateEndpoint} onChange={(event) => setUpdateEndpoint(event.target.value)} spellCheck={false} />
        </label>
        <label>
          최대 단계
          <input
            type="number"
            min={1}
            max={16}
            value={maxSteps}
            onChange={(event) => setMaxSteps(Number(event.target.value))}
          />
        </label>
        {localError ? <p className="form-error">{localError}</p> : null}
        <div className="dialog-actions">
          <button type="button" onClick={onClose} disabled={saving}>
            취소
          </button>
          <button type="button" className="primary" onClick={() => void submit()} disabled={saving}>
            저장
          </button>
        </div>
      </section>
    </div>
  );
}
