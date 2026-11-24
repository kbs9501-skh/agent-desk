import type { ApprovalPrompt } from "./prompt";
import type { ToolCall } from "../types";

export type { ApprovalPrompt };

export function isWindowsAbsolute(path: string): boolean {
  return path.startsWith("\\\\") || path.startsWith("//") || /^[A-Za-z]:[\\/]/.test(path);
}

export function normalizeWindowsPath(input: string): string {
  const replaced = input.replaceAll("/", "\\");
  let prefix = "";
  let rest = replaced;
  if (replaced.startsWith("\\\\")) {
    prefix = "\\\\";
    rest = replaced.slice(2);
  } else if (/^[A-Za-z]:/.test(replaced)) {
    prefix = replaced.slice(0, 2);
    rest = replaced.slice(2);
  }
  const parts: string[] = [];
  for (const part of rest.split("\\")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!prefix) parts.push("..");
      continue;
    }
    parts.push(part);
  }
  if (!prefix) return parts.join("\\");
  if (prefix.startsWith("\\\\")) return `${prefix}${parts.join("\\")}`;
  return `${prefix}\\${parts.join("\\")}`;
}

export function resolveAgainstWorkspace(workspace: string, requested: string): string {
  if (isWindowsAbsolute(requested)) return normalizeWindowsPath(requested);
  const root = normalizeWindowsPath(workspace).replace(/\\+$/, "");
  return normalizeWindowsPath(`${root}\\${requested}`);
}

export function isWithinWorkspace(workspace: string, requested: string): boolean {
  if (!workspace.trim()) return false;
  const root = normalizeWindowsPath(workspace).replace(/\\+$/, "").toLowerCase();
  const full = resolveAgainstWorkspace(workspace, requested).replace(/\\+$/, "").toLowerCase();
  return full === root || full.startsWith(`${root}\\`);
}

export function parseToolArguments(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

function stringField(args: Record<string, unknown> | null, key: string): string | null {
  if (!args) return null;
  const value = args[key];
  return typeof value === "string" ? value : null;
}

export function approvalForCall(call: Pick<ToolCall, "name" | "arguments">, workspaceDir: string): ApprovalPrompt | null {
  const args = parseToolArguments(call.arguments);
  if (call.name === "write_file") {
    const path = stringField(args, "path");
    const content = stringField(args, "content") ?? "";
    return {
      tool: "write_file",
      display: path ?? call.arguments,
      preview: content.length > 400 ? `${content.slice(0, 400)}…` : content,
    };
  }
  if (call.name === "run_shell") {
    return {
      tool: "run_shell",
      display: stringField(args, "command") ?? call.arguments,
      preview: "",
    };
  }
  if (call.name === "read_file" || call.name === "list_dir") {
    const path = stringField(args, "path");
    if (path === null || !isWithinWorkspace(workspaceDir, path)) {
      return {
        tool: call.name,
        display: path ?? call.arguments,
        preview: "작업 폴더 밖의 경로입니다.",
      };
    }
    return null;
  }
  return {
    tool: call.name,
    display: call.arguments,
    preview: "알 수 없는 도구입니다.",
  };
}
