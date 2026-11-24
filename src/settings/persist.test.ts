import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { SettingsDraft } from "../types";
import { buildSaveRequest, settingsFileText } from "./persist";

const secret = "sk-live-plaintext-should-not-persist";

function draft(): SettingsDraft {
  return {
    baseUrl: "https://proxy.example/v1",
    models: ["company-model"],
    selectedModel: "company-model",
    workspaceDir: "C:\\work",
    updateEndpoint: "https://updates.example.invalid/agent-desk/{{target}}/{{arch}}/{{current_version}}",
    maxSteps: 8,
    apiKey: secret,
    clearApiKey: false,
  };
}

describe("settings persistence", () => {
  test("settings file never contains the api key in plaintext", () => {
    const request = buildSaveRequest(draft());
    expect(request.apiKey).toBe(secret);
    expect(request.settings).not.toHaveProperty("apiKey");
    const text = settingsFileText(request.settings);
    expect(text.includes(secret)).toBe(false);
    expect(text.toLowerCase().includes("apikey")).toBe(false);
    expect(text.toLowerCase().includes("api_key")).toBe(false);

    const dir = mkdtempSync(path.join(tmpdir(), "agent-desk-settings-"));
    const file = path.join(dir, "settings.json");
    writeFileSync(file, text, "utf8");
    const disk = readFileSync(file, "utf8");
    expect(disk.includes(secret)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a blank api key is not written and does not clear an existing key by itself", () => {
    const request = buildSaveRequest({ ...draft(), apiKey: "   ", clearApiKey: false });
    expect(request.apiKey).toBeNull();
    expect(request.clearApiKey).toBe(false);
    expect(settingsFileText(request.settings).includes(secret)).toBe(false);
  });
});
