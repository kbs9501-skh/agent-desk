import { useEffect, useRef, useState } from "react";
import { runAgentLoop } from "../agent/loop";
import type { ApprovalPrompt } from "../agent/prompt";
import { TOOL_DEFINITIONS } from "../agent/tools";
import * as api from "../platform/api";
import { buildSaveRequest } from "../settings/persist";
import type { AgentStep, ConversationMessage, LoopMessage, SessionSummary, SettingsDraft, StoredSettings } from "../types";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toWire(message: LoopMessage): ConversationMessage {
  return {
    role: message.role,
    content: message.content,
    toolCalls: message.toolCalls,
    toolCallId: message.toolCallId,
    name: message.name,
  };
}

export function useDesk() {
  const [settings, setSettings] = useState<StoredSettings | null>(null);
  const [hasKey, setHasKey] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<LoopMessage[]>([]);
  const [steps, setSteps] = useState<AgentStep[]>([]);
  const [draft, setDraft] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [approval, setApproval] = useState<ApprovalPrompt | null>(null);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [desktop, setDesktop] = useState(true);
  const approvalWaiter = useRef<((allowed: boolean) => void) | null>(null);
  const stopRef = useRef(false);
  const seenSteps = useRef(new Set<string>());

  async function openSession(id: string) {
    try {
      const loaded = await api.loadSession(id);
      seenSteps.current = new Set(loaded.steps.map((step) => step.id));
      setActiveId(id);
      setMessages(loaded.messages.map((message) => ({ ...message, toolCalls: message.toolCalls ?? [] })));
      setSteps(loaded.steps);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      if (!api.inTauri()) {
        setDesktop(false);
        setLoading(false);
        return;
      }
      try {
        const [loadedSettings, keyPresent, listed] = await Promise.all([
          api.getSettings(),
          api.hasApiKey(),
          api.listSessions(),
        ]);
        if (cancelled) return;
        setSettings(loadedSettings);
        setHasKey(keyPresent);
        let next = listed;
        if (next.length === 0) {
          const created = await api.createSession();
          next = [created];
        }
        setSessions(next);
        await openSession(next[0].id);
      } catch (caught) {
        if (!cancelled) setError(messageOf(caught));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, []);

  function decide(allowed: boolean) {
    approvalWaiter.current?.(allowed);
    approvalWaiter.current = null;
    setApproval(null);
  }

  function stop() {
    stopRef.current = true;
    decide(false);
  }

  async function rememberStep(sessionId: string, step: AgentStep) {
    setSteps((current) => {
      const index = current.findIndex((item) => item.id === step.id);
      if (index === -1) return [...current, step];
      const next = current.slice();
      next[index] = step;
      return next;
    });
    const first = !seenSteps.current.has(step.id);
    seenSteps.current.add(step.id);
    if (first || step.status !== "running") {
      await api.upsertStep(sessionId, { ...step, createdAt: Date.now() });
    }
  }

  async function send() {
    const text = draft.trim();
    if (!text || running || !settings || !activeId) return;
    if (!hasKey) {
      setError("설정에서 API 키를 저장하세요.");
      setSettingsOpen(true);
      return;
    }
    const sessionId = activeId;
    const wasEmpty = messages.length === 0;
    const userMessage: LoopMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: text,
      toolCalls: [],
    };
    setDraft("");
    setError(null);
    setRunning(true);
    stopRef.current = false;
    setMessages((current) => [...current, userMessage]);
    try {
      await api.appendMessage(sessionId, userMessage.id, toWire(userMessage));
      if (wasEmpty) {
        const title = text.replace(/\s+/g, " ").slice(0, 32);
        await api.setSessionTitle(sessionId, title);
        setSessions((current) => current.map((session) => (session.id === sessionId ? { ...session, title } : session)));
      }
      const prior = [...messages, userMessage];
      await runAgentLoop({
        messages: prior,
        tools: TOOL_DEFINITIONS,
        workspaceDir: settings.workspaceDir,
        maxSteps: settings.maxSteps,
        nextId: () => crypto.randomUUID(),
        shouldStop: () => stopRef.current,
        model: {
          complete: ({ messages: history, tools, onDelta }) =>
            api.chatComplete({ messages: history.map(toWire), tools }, (piece) => onDelta?.(piece)),
        },
        approve: (prompt) =>
          new Promise<boolean>((resolve) => {
            approvalWaiter.current = resolve;
            setApproval(prompt);
          }),
        execute: (call, userConfirmed) =>
          api.executeTool({ name: call.name, arguments: call.arguments, userConfirmed }),
        onStep: (step) => {
          void rememberStep(sessionId, step).catch((caught) => setError(messageOf(caught)));
        },
        onMessage: (message) => {
          setMessages((current) => [...current, message]);
          void api.appendMessage(sessionId, message.id, toWire(message)).catch((caught) => setError(messageOf(caught)));
        },
      });
      const listed = await api.listSessions();
      setSessions(listed);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setRunning(false);
      stopRef.current = false;
      setApproval(null);
    }
  }

  async function newSession() {
    if (running) return;
    try {
      const created = await api.createSession();
      setSessions((current) => [created, ...current]);
      await openSession(created.id);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  async function removeSession(id: string) {
    if (running) return;
    if (!window.confirm("이 세션을 삭제할까요?")) return;
    try {
      await api.deleteSession(id);
      const remaining = sessions.filter((session) => session.id !== id);
      if (remaining.length === 0) {
        const created = await api.createSession();
        setSessions([created]);
        await openSession(created.id);
        return;
      }
      setSessions(remaining);
      if (activeId === id) await openSession(remaining[0].id);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  async function saveSettings(next: SettingsDraft) {
    const saved = await api.saveSettings(buildSaveRequest(next));
    setSettings(saved);
    setHasKey(await api.hasApiKey());
    setSettingsOpen(false);
  }

  async function selectModel(model: string) {
    if (!settings) return;
    try {
      const saved = await api.saveSettings(
        buildSaveRequest({ ...settings, selectedModel: model, apiKey: "", clearApiKey: false }),
      );
      setSettings(saved);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  async function checkUpdate() {
    setUpdateNote("확인 중…");
    try {
      const status = await api.checkForUpdate();
      if (!status.available) {
        setUpdateNote("설치된 버전이 최신입니다.");
        return;
      }
      const install = window.confirm(`버전 ${status.version}을 설치할까요?`);
      if (!install) {
        setUpdateNote(`업데이트 ${status.version}이 있습니다.`);
        return;
      }
      await api.installUpdate();
      setUpdateNote("업데이트를 설치하고 있습니다.");
    } catch (caught) {
      setUpdateNote(messageOf(caught));
    }
  }

  return {
    settings,
    hasKey,
    sessions,
    activeId,
    messages,
    steps,
    draft,
    setDraft,
    running,
    error,
    setError,
    settingsOpen,
    setSettingsOpen,
    approval,
    decide,
    updateNote,
    loading,
    desktop,
    send,
    stop,
    newSession,
    removeSession,
    openSession,
    saveSettings,
    selectModel,
    checkUpdate,
    pickWorkspace: api.pickWorkspace,
  };
}
