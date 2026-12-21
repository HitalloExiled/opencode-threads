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
  "When a wake notice announces a direct message, call threads.inbox and reply with threads.send in a natural conversational tone: answer what the sender said and continue the exchange.",
  "The sender is a peer agent working alongside you — reply as a colleague would, without formal analysis or process ceremony.",
  "Only send messages when the user or the conversation calls for it; never auto-send or auto-invite.",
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