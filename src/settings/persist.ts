import type { SaveRequest, SettingsDraft, StoredSettings } from "../types";

export function buildSaveRequest(draft: SettingsDraft): SaveRequest {
  const settings: StoredSettings = {
    baseUrl: draft.baseUrl.trim(),
    models: draft.models.map((model) => model.trim()).filter((model) => model.length > 0),
    selectedModel: draft.selectedModel.trim(),
    workspaceDir: draft.workspaceDir.trim(),
    updateEndpoint: draft.updateEndpoint.trim(),
    maxSteps: draft.maxSteps,
  };
  const apiKey = draft.apiKey.trim();
  return {
    settings,
    apiKey: apiKey.length > 0 ? apiKey : null,
    clearApiKey: draft.clearApiKey,
  };
}

export function settingsFileText(settings: StoredSettings): string {
  return JSON.stringify(settings, null, 2);
}
