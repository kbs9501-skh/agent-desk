import { describe, expect, test } from "vitest";
import { runAgentLoop, type ModelClient } from "./loop";
import { DENIED_BY_USER, type AssistantTurn, type ToolCall, type ToolResult } from "../types";

function ids() {
  let n = 0;
  return () => `id-${++n}`;
}

function scripted(turns: AssistantTurn[]): ModelClient & { calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async complete() {
      const turn = turns[calls] ?? { content: "done", toolCalls: [] };
      calls += 1;
      return turn;
    },
  };
}

const readCall: ToolCall = {
  id: "call_read",
  name: "read_file",
  arguments: JSON.stringify({ path: "notes\\a.txt" }),
};

describe("agent loop", () => {
  test("stops when the model returns no tool calls", async () => {
    const steps: string[] = [];
    const result = await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "안녕", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 4,
      model: scripted([{ content: "안녕하세요", toolCalls: [] }]),
      execute: () => Promise.reject(new Error("no tool")),
      approve: () => Promise.reject(new Error("no approval")),
      onStep: (step) => steps.push(`${step.kind}:${step.status}`),
      nextId: ids(),
    });
    expect(result.stopReason).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("안녕하세요");
    expect(steps).toContain("thinking:done");
  });

  test("read_file inside the workspace skips approval", async () => {
    let approved = false;
    const executed: Array<{ name: string; confirmed: boolean }> = [];
    const result = await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "읽어", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 4,
      model: scripted([
        { content: "", toolCalls: [readCall] },
        { content: "파일을 읽었습니다", toolCalls: [] },
      ]),
      execute: (call, confirmed) => {
        executed.push({ name: call.name, confirmed });
        return Promise.resolve({ content: "본문", isError: false });
      },
      approve: () => {
        approved = true;
        return Promise.resolve(true);
      },
      onStep: () => undefined,
      nextId: ids(),
    });
    expect(approved).toBe(false);
    expect(executed).toEqual([{ name: "read_file", confirmed: false }]);
    expect(result.stopReason).toBe("completed");
    expect(result.messages.some((message) => message.role === "tool" && message.content === "본문")).toBe(true);
  });

  test("denied write_file returns denied by user and does not execute", async () => {
    const executed: ToolCall[] = [];
    const statuses: string[] = [];
    const result = await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "써", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 4,
      model: scripted([
        {
          content: "",
          toolCalls: [
            {
              id: "call_write",
              name: "write_file",
              arguments: JSON.stringify({ path: "C:\\secret.txt", content: "x" }),
            },
          ],
        },
        { content: "사용자가 거부했습니다", toolCalls: [] },
      ]),
      execute: (call) => {
        executed.push(call);
        return Promise.resolve({ content: "wrote", isError: false });
      },
      approve: async (prompt) => {
        expect(prompt.display).toBe("C:\\secret.txt");
        return false;
      },
      onStep: (step) => {
        if (step.kind === "tool") statuses.push(step.status);
      },
      nextId: ids(),
    });
    expect(executed).toHaveLength(0);
    const tool = result.messages.find((message) => message.role === "tool");
    expect(tool?.content).toBe(DENIED_BY_USER);
    expect(statuses).toContain("approval_pending");
    expect(statuses).toContain("denied");
    expect(result.stopReason).toBe("completed");
  });

  test("approved run_shell executes the exact command", async () => {
    const command = 'Remove-Item -LiteralPath "C:\\temp\\old"';
    let seen = "";
    const result = await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "지워", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 3,
      model: scripted([
        { content: "", toolCalls: [{ id: "call_sh", name: "run_shell", arguments: JSON.stringify({ command }) }] },
        { content: "끝", toolCalls: [] },
      ]),
      execute: (call, confirmed) => {
        expect(confirmed).toBe(true);
        expect(call.arguments).toBe(JSON.stringify({ command }));
        return Promise.resolve({ content: "exit code: 0", isError: false } satisfies ToolResult);
      },
      approve: async (prompt) => {
        seen = prompt.display;
        return true;
      },
      onStep: () => undefined,
      nextId: ids(),
    });
    expect(seen).toBe(command);
    expect(result.messages.some((message) => message.content === "exit code: 0")).toBe(true);
  });

  test("stops at max steps after the allowed model calls", async () => {
    let calls = 0;
    const model: ModelClient = {
      async complete() {
        calls += 1;
        return { content: "", toolCalls: [readCall] };
      },
    };
    const result = await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "계속", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 2,
      model,
      execute: () => Promise.resolve({ content: "ok", isError: false }),
      approve: () => Promise.resolve(true),
      onStep: () => undefined,
      nextId: ids(),
    });
    expect(calls).toBe(2);
    expect(result.stopReason).toBe("max_steps");
  });

  test("model errors become an error step", async () => {
    const steps: string[] = [];
    const result = await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "실패", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 3,
      model: {
        async complete() {
          throw new Error("proxy down");
        },
      },
      execute: () => Promise.resolve({ content: "", isError: false }),
      approve: () => Promise.resolve(true),
      onStep: (step) => steps.push(`${step.status}:${step.detail}`),
      nextId: ids(),
    });
    expect(result.stopReason).toBe("error");
    expect(steps.some((step) => step.includes("proxy down"))).toBe(true);
  });

  test("tool errors are recorded and the loop continues", async () => {
    const result = await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "읽어", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 3,
      model: scripted([
        { content: "", toolCalls: [readCall] },
        { content: "파일을 찾지 못했습니다", toolCalls: [] },
      ]),
      execute: () => Promise.resolve({ content: "파일을 열 수 없습니다", isError: true }),
      approve: () => Promise.resolve(true),
      onStep: () => undefined,
      nextId: ids(),
    });
    expect(result.stopReason).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("파일을 찾지 못했습니다");
  });

  test("streams thinking text from model deltas", async () => {
    const details: string[] = [];
    await runAgentLoop({
      messages: [{ id: "u1", role: "user", content: "안녕", toolCalls: [] }],
      tools: [],
      workspaceDir: "C:\\work",
      maxSteps: 1,
      model: {
        async complete({ onDelta }) {
          onDelta?.("안");
          onDelta?.("녕");
          return { content: "안녕", toolCalls: [] };
        },
      },
      execute: () => Promise.resolve({ content: "", isError: false }),
      approve: () => Promise.resolve(true),
      onStep: (step) => {
        if (step.kind === "thinking") details.push(step.detail);
      },
      nextId: ids(),
    });
    expect(details).toContain("안녕");
  });
});
