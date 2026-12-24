/**
 * Contract tests for the static system injection (src/server/inject.ts).
 *
 * The compaction request is built with the SAME system as the agent loop, so
 * both hooks must push byte-identical parts — any divergence shifts the head
 * and makes the provider re-prefill the whole conversation.
 */

import { describe, expect, test } from "bun:test";

import { onCompaction, onContext, THREADS_SYSTEM_NOTE, type InjectEvent } from "../src/server/inject";

describe("threads system injection", () => {
  test("context appends the threads guidance block", () => {
    const event: InjectEvent = { sessionID: "ses_test", system: [] };
    onContext(event);
    expect(event.system.length).toBe(1);
    expect(event.system[0]!.text).toBe(THREADS_SYSTEM_NOTE);
  });

  test("compaction appends the exact same bytes as context", () => {
    const context: InjectEvent = { sessionID: "ses_test", system: [] };
    const compaction: InjectEvent = { sessionID: "ses_test", system: [] };
    onContext(context);
    onCompaction(compaction);
    expect(compaction.system).toEqual(context.system);
  });

  test("the block is static and enforces question-and-answer discipline", () => {
    expect(THREADS_SYSTEM_NOTE).toContain("threads.inbox");
    expect(THREADS_SYSTEM_NOTE).toContain("question and answer");
    expect(THREADS_SYSTEM_NOTE).toContain("No question means no reply");
  });
});