/**
 * Catalog contract: Code Mode truncates a tool description with an ellipsis
 * around 119 characters, so anything past that never reaches the model. Keep
 * every description inside the budget, with the load-bearing sentence first.
 *
 * The threads tools are factory functions (`sendTool(ctx)` …), so this drives
 * them with a throwaway context to read their descriptions and parameters.
 */

import { describe, expect, test } from "bun:test";
import { inboxTool, logTool, renameTool, sendTool, sessionsTool, THREADS_NAMESPACE } from "../threads";

const BUDGET = 110;
const MAX_PARAM_WORDS = 6;

interface ToolLike {
  name: string;
  description: string;
  input: { shape: Record<string, { description?: string }> };
}

// The factories only close over `ctx` inside `execute`; construction does not
// touch it, so a throwaway context is enough to read the metadata.
const ctx = {} as never;
const tools = [sendTool(ctx), sessionsTool(ctx), inboxTool(ctx), logTool(ctx), renameTool(ctx)] as unknown as ToolLike[];

describe("catalog descriptions", () => {
  test("every tool and the namespace fit the budget", () => {
    expect(THREADS_NAMESPACE.description.length).toBeLessThanOrEqual(BUDGET);
    for (const tool of tools) {
      expect(tool.description.length, tool.name).toBeLessThanOrEqual(BUDGET);
    }
  });

  test("the namespace is the threads group", () => {
    expect(THREADS_NAMESPACE.name).toBe("threads");
  });

  test("keeps every parameter description short enough for the catalog", () => {
    for (const tool of tools) {
      for (const [name, property] of Object.entries(tool.input.shape)) {
        const description = property.description ?? "";
        expect(description.length, `${tool.name}.${name}`).toBeGreaterThan(0);
        expect(
          description.split(/\s+/).filter(Boolean).length,
          `${tool.name}.${name}`,
        ).toBeLessThanOrEqual(MAX_PARAM_WORDS);
      }
    }
  });
});