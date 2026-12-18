import { Channel, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AssistantTurn,
  ConversationMessage,
  PersistedStep,
  SaveRequest,
  SessionSummary,
  StoredSettings,
  ToolResult,
} from "../types";

export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function getSettings(): Promise<StoredSettings> {
  return invoke<StoredSettings>("get_settings");
}

export function saveSettings(request: SaveRequest): Promise<StoredSettings> {
  return invoke<StoredSettings>("save_settings", { request });
}

export function hasApiKey(): Promise<boolean> {
  return invoke<boolean>("has_api_key");
}

export function listSessions(): Promise<SessionSummary[]> {
  return invoke<SessionSummary[]>("list_sessions");
}

export function createSession(): Promise<SessionSummary> {
  return invoke<SessionSummary>("create_session");
}

export function deleteSession(id: string): Promise<void> {
  return invoke("delete_session", { id });
}

export function setSessionTitle(id: string, title: string): Promise<void> {
  return invoke("set_session_title", { id, title });
}

export function loadSession(id: string): Promise<{ messages: Array<ConversationMessage & { id: string }>; steps: PersistedStep[] }> {
  return invoke("load_session", { id });
}

export function appendMessage(sessionId: string, id: string, message: ConversationMessage): Promise<void> {
  return invoke("append_message", { request: { sessionId, id, message } });
}

export function upsertStep(sessionId: string, step: PersistedStep): Promise<void> {
  return invoke("upsert_step", { request: { sessionId, step } });
}

export function executeTool(request: { name: string; arguments: string; userConfirmed: boolean }): Promise<ToolResult> {
  return invoke<ToolResult>("execute_tool", { request });
}

export async function chatComplete(
  request: { messages: ConversationMessage[]; tools: unknown },
  onPiece: (piece: string) => void,
): Promise<AssistantTurn> {
  const onDelta = new Channel<string>();
  onDelta.onmessage = (piece) => onPiece(piece);
  return invoke<AssistantTurn>("chat_complete", { request, onDelta });
}

export function checkForUpdate(): Promise<{ available: boolean; version: string; notes: string }> {
  return invoke("check_for_update");
}

export function installUpdate(): Promise<string> {
  return invoke("install_update");
}

export async function pickWorkspace(): Promise<string | null> {
  const selected = await open({ directory: true, multiple: false, title: "작업 폴더" });
  return typeof selected === "string" ? selected : null;
}
