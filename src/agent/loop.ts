import { approvalForCall } from "./policy";
import type { ApprovalPrompt } from "./prompt";
import { DENIED_BY_USER, type AgentStep, type AssistantTurn, type LoopMessage, type ToolCall, type ToolResult } from "../types";

export type StopReason = "completed" | "max_steps" | "error" | "stopped";

export type ModelClient = {
  complete(input: {
    messages: LoopMessage[];
    tools: unknown;
    onDelta?: (piece: string) => void;
  }): Promise<AssistantTurn>;
};

export type LoopOptions = {
  messages: LoopMessage[];
  tools: unknown;
  workspaceDir: string;
  maxSteps: number;
  model: ModelClient;
  execute: (call: ToolCall, userConfirmed: boolean) => Promise<ToolResult>;
  approve: (prompt: ApprovalPrompt) => Promise<boolean>;
  onStep: (step: AgentStep) => void;
  onMessage?: (message: LoopMessage) => void;
  nextId: () => string;
  shouldStop?: () => boolean;
};

export type LoopResult = {
  messages: LoopMessage[];
  stopReason: StopReason;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toolMessage(id: string, call: ToolCall, content: string): LoopMessage {
  return {
    id,
    role: "tool",
    content,
    toolCalls: [],
    toolCallId: call.id,
    name: call.name,
  };
}

export async function runAgentLoop(options: LoopOptions): Promise<LoopResult> {
  const messages = options.messages.map((message) => ({ ...message, toolCalls: [...message.toolCalls] }));
  const maxSteps = Math.max(1, options.maxSteps);

  for (let round = 0; round < maxSteps; round += 1) {
    if (options.shouldStop?.()) return { messages, stopReason: "stopped" };

    const thinkingId = options.nextId();
    let streamed = "";
    options.onStep({ id: thinkingId, kind: "thinking", status: "running", title: "응답 생성", detail: "" });
    let turn: AssistantTurn;
    try {
      turn = await options.model.complete({
        messages,
        tools: options.tools,
        onDelta: (piece) => {
          streamed += piece;
          options.onStep({ id: thinkingId, kind: "thinking", status: "running", title: "응답 생성", detail: streamed });
        },
      });
    } catch (error) {
      const detail = messageOf(error);
      options.onStep({ id: thinkingId, kind: "thinking", status: "error", title: "응답 생성", detail });
      options.onStep({ id: options.nextId(), kind: "error", status: "error", title: "오류", detail });
      return { messages, stopReason: "error" };
    }

    const content = turn.content || streamed;
    options.onStep({ id: thinkingId, kind: "thinking", status: "done", title: "응답 생성", detail: content });
    const assistant: LoopMessage = {
      id: options.nextId(),
      role: "assistant",
      content,
      toolCalls: turn.toolCalls,
    };
    messages.push(assistant);
    options.onMessage?.(assistant);

    if (turn.toolCalls.length === 0) return { messages, stopReason: "completed" };

    for (const call of turn.toolCalls) {
      if (options.shouldStop?.()) {
        const denied = toolMessage(options.nextId(), call, DENIED_BY_USER);
        messages.push(denied);
        options.onMessage?.(denied);
        options.onStep({
          id: options.nextId(),
          kind: "tool",
          status: "denied",
          title: call.name,
          detail: DENIED_BY_USER,
        });
        return { messages, stopReason: "stopped" };
      }

      const prompt = approvalForCall(call, options.workspaceDir);
      const stepId = options.nextId();
      let confirmed = false;
      if (prompt) {
        options.onStep({
          id: stepId,
          kind: "tool",
          status: "approval_pending",
          title: call.name,
          detail: prompt.display,
        });
        const allowed = await options.approve(prompt);
        if (!allowed || options.shouldStop?.()) {
          const denied = toolMessage(options.nextId(), call, DENIED_BY_USER);
          messages.push(denied);
          options.onMessage?.(denied);
          options.onStep({ id: stepId, kind: "tool", status: "denied", title: call.name, detail: prompt.display });
          if (options.shouldStop?.()) return { messages, stopReason: "stopped" };
          continue;
        }
        confirmed = true;
      }

      options.onStep({
        id: stepId,
        kind: "tool",
        status: "running",
        title: call.name,
        detail: prompt?.display ?? call.arguments,
      });
      let result: ToolResult;
      try {
        result = await options.execute(call, confirmed);
      } catch (error) {
        result = { content: messageOf(error), isError: true };
      }
      const denied = result.content.trim() === DENIED_BY_USER;
      const status = denied ? "denied" : result.isError ? "error" : "done";
      options.onStep({ id: stepId, kind: "tool", status, title: call.name, detail: result.content });
      const tool = toolMessage(options.nextId(), call, result.content);
      messages.push(tool);
      options.onMessage?.(tool);
    }
  }

  options.onStep({
    id: options.nextId(),
    kind: "error",
    status: "error",
    title: "단계 제한",
    detail: `최대 ${maxSteps}단계에 도달했습니다.`,
  });
  return { messages, stopReason: "max_steps" };
}
