export type ToolCall = {
  id: string;
  name: string;
  arguments: string;
};

export type ConversationMessage = {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls: ToolCall[];
  toolCallId?: string;
  name?: string;
};

export type LoopMessage = ConversationMessage & { id: string };

export type StepStatus = "running" | "approval_pending" | "done" | "denied" | "error";

export type AgentStep = {
  id: string;
  kind: "thinking" | "tool" | "error";
  status: StepStatus;
  title: string;
  detail: string;
};

export type StoredSettings = {
  baseUrl: string;
  models: string[];
  selectedModel: string;
  workspaceDir: string;
  updateEndpoint: string;
  maxSteps: number;
};

export type SettingsDraft = StoredSettings & {
  apiKey: string;
  clearApiKey: boolean;
};

export type SaveRequest = {
  settings: StoredSettings;
  apiKey: string | null;
  clearApiKey: boolean;
};

export type SessionSummary = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
};

export type PersistedMessage = LoopMessage;

export type PersistedStep = AgentStep & { createdAt: number };

export type ToolResult = {
  content: string;
  isError: boolean;
};

export type AssistantTurn = {
  content: string;
  toolCalls: ToolCall[];
};

export const DENIED_BY_USER = "denied by user";
