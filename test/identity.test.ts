/**
 * Contract tests for the session identity composition (src/server/identity.ts).
 *
 * The human-facing label is `agent (model) - session` (Rafael, s10): the chat
 * UI and the tool outputs must name the agent AND the model behind it, with
 * graceful fallbacks when either is missing.
 */

import { describe, expect, test } from "bun:test";

import { identityLabel, modelLabel, type SessionIdentity } from "../src/server/identity";

const entry = (over: Partial<SessionIdentity> = {}): SessionIdentity => ({
  id: "ses_x",
  title: "Alpha",
  agent: "",
  directory: "/proj/alpha",
  model: "",
  ...over,
});

describe("identityLabel", () => {
  test("agent (model) - session when both exist", () => {
    expect(identityLabel(entry({ agent: "executor", model: "local/qwen4:x" }), "ses_x")).toBe(
      "executor (local/qwen4:x) - Alpha",
    );
  });

  test("agent - session when there is no model", () => {
    expect(identityLabel(entry({ agent: "build" }), "ses_x")).toBe("build - Alpha");
  });

  test("session alone when there is no agent", () => {
    expect(identityLabel(entry(), "ses_x")).toBe("Alpha");
  });

  test("falls back to directory basename, then id", () => {
    expect(identityLabel(entry({ title: "", agent: "executor" }), "ses_x")).toBe("executor - alpha");
    expect(identityLabel(entry({ title: "", directory: "" }), "ses_x")).toBe("ses_x");
    expect(identityLabel(undefined, "ses_x")).toBe("ses_x");
  });
});

describe("modelLabel", () => {
  test("id as-is; variant appended when not already included", () => {
    expect(modelLabel(undefined)).toBe("");
    expect(modelLabel({ id: "local/qwen4:x" })).toBe("local/qwen4:x");
    expect(modelLabel({ id: "local/qwen4:x", variant: "2x256k" })).toBe("local/qwen4:x:2x256k");
    expect(modelLabel({ id: "local/qwen4:x:2x256k", variant: "2x256k" })).toBe("local/qwen4:x:2x256k");
  });
});