/**
 * Threads GUI shared types — ambient globals (no import/export) so every
 * `gui/*.ts` file sees them. The file is listed in `gui/tsconfig.json`'s
 * `files`, alongside the Psychoscript contract declarations.
 *
 * `ThreadMessage` mirrors the server's `ThreadMessage` (src/rpc.ts) across the
 * `opencode.threads` RPC; the GUI never opens threads.db, it talks to the RPC.
 */

interface ThreadMessage {
  id: number;
  fromSession: string;
  toSession: string;
  text: string;
  noReply: boolean;
  replyTo: number | null;
  createdAt: string;
  /** Whether the recipient has read it (from the store's `message_reads`). */
  read: boolean;
  /** Resolved sender label (session title, directory basename, or id). */
  fromLabel: string;
  /** Resolved recipient label. */
  toLabel: string;
}

/** The RPC client the chat body talks to (gui/rpc.ts). */
interface ThreadsRpcClient {
  timeline(input?: { limit?: number }): Promise<ThreadMessage[]>;
}

/** The localized-string function the body receives (`I18n.T`). */
type TFunc = (key: string, args?: Record<string, any>) => string;