/**
 * Static system injection (prefix-cache safe).
 *
 * A constant block that teaches the agent the natural peer-to-peer protocol for
 * direct messages: wake → pull → reply conversationally, without re-analysing
 * the situation on every notice. The bytes are STATIC (no per-session state),
 * so the same text goes into `context` and `compaction` — the compaction
 * request is built with the SAME system as the agent loop, and any divergence
 * would make the provider re-prefill the whole conversation.
 */

export const THREADS_SYSTEM_NOTE = [
  "Direct messages between agent sessions are available: threads.send, threads.inbox, threads.sessions, threads.log.",
  "A thread is question and answer: one agent asks, the other answers. When a wake notice announces a message, call threads.inbox and reply with threads.send only if it asked or required something from you.",
  "No question means no reply — never send a message that answers nothing.",
].join("\n");

/** The shape the session hooks hand us (same as notes/memory). */
export type InjectEvent = {
  sessionID: string;
  system: { type: "text"; text: string }[];
};

/** Agent-loop request: append the threads guidance block. */
export function onContext(event: InjectEvent): void {
  event.system.push({ type: "text", text: THREADS_SYSTEM_NOTE });
}

/** Compaction request: byte-identical push (prefix-cache contract). */
export function onCompaction(event: InjectEvent): void {
  event.system.push({ type: "text", text: THREADS_SYSTEM_NOTE });
}