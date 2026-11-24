import { describe, expect, test } from "vitest";
import { approvalForCall, isWithinWorkspace, normalizeWindowsPath, resolveAgainstWorkspace } from "./policy";

describe("windows path policy", () => {
  test("keeps a relative file inside the workspace", () => {
    expect(isWithinWorkspace("C:\\work", "notes\\a.txt")).toBe(true);
    expect(resolveAgainstWorkspace("C:\\work", "notes\\a.txt")).toBe("C:\\work\\notes\\a.txt");
  });

  test("parent segments and sibling prefixes escape", () => {
    expect(isWithinWorkspace("C:\\work", "..\\Windows\\win.ini")).toBe(false);
    expect(isWithinWorkspace("C:\\work", "C:\\workspace\\a.txt")).toBe(false);
    expect(normalizeWindowsPath("C:\\work\\.\\a\\..\\b")).toBe("C:\\work\\b");
  });

  test("folds case and mixed slashes", () => {
    expect(isWithinWorkspace("c:\\work", "Notes/A.txt")).toBe(true);
  });
});

describe("approval gating", () => {
  test("write_file always asks and shows the exact path", () => {
    const prompt = approvalForCall(
      { name: "write_file", arguments: JSON.stringify({ path: "notes\\a.txt", content: "hello" }) },
      "C:\\work",
    );
    expect(prompt).toEqual({ tool: "write_file", display: "notes\\a.txt", preview: "hello" });
  });

  test("run_shell always asks and shows the exact command", () => {
    const command = 'Get-ChildItem "C:\\Program Files"';
    const prompt = approvalForCall(
      { name: "run_shell", arguments: JSON.stringify({ command }) },
      "C:\\work",
    );
    expect(prompt?.display).toBe(command);
    expect(prompt?.tool).toBe("run_shell");
  });

  test("read_file inside the workspace does not ask", () => {
    expect(
      approvalForCall({ name: "read_file", arguments: JSON.stringify({ path: "notes\\a.txt" }) }, "C:\\work"),
    ).toBeNull();
  });

  test("read_file outside the workspace asks with the exact path", () => {
    const path = "..\\..\\Windows\\win.ini";
    const prompt = approvalForCall({ name: "read_file", arguments: JSON.stringify({ path }) }, "C:\\work");
    expect(prompt?.display).toBe(path);
  });

  test("unknown tools are risky", () => {
    const raw = "{\"url\":\"https://example.invalid\"}";
    const prompt = approvalForCall({ name: "fetch_url", arguments: raw }, "C:\\work");
    expect(prompt?.tool).toBe("fetch_url");
    expect(prompt?.display).toBe(raw);
  });
});
