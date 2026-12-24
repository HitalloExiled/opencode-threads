/**
 * Server-side bus for message writes.
 *
 * The tools (`send`, `inbox`) write `threads.db` in the server process; the GUI
 * learns about those writes through a `ThreadsRpc` event. Keeping the bus here
 * decouples the writers from the RPC registration, which is created in
 * `index.ts` before the tools run. Never throws at the writer.
 */

import type { ThreadChange } from "./rpc.js";

type Listener = (change: ThreadChange) => void;

const listeners = new Set<Listener>();

/** Registers a listener; the returned function removes it. */
export function onThreadChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tells every listener that a message was written or read. */
export function emitThreadChange(change: ThreadChange): void {
  for (const listener of listeners) {
    try {
      listener(change);
    } catch (error) {
      console.error(
        `[threads] thread change listener failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}