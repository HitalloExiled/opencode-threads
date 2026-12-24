/**
 * Threads GUI shared types — ambient globals (no import/export) so every
 * `src/gui/*.ts` file sees them. The file is listed in `src/gui/tsconfig.json`'s
 * `files`, alongside the Psychoscript contract declarations.
 *
 * `ThreadMessage` mirrors the server's `ThreadMessage` (src/server/rpc.ts) across the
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

/** The RPC result of `setNickname` (rpc.ts). */
interface NicknameResult {
  ok: boolean;
  /** The new nickname, or `null` when it was removed (empty input). */
  nickname: string | null;
  /** Machine-readable failure reason when `ok` is false. */
  error?: string;
}

/** The RPC client the chat body talks to (rpc.ts). */
interface ThreadsRpcClient {
  timeline(input?: { limit?: number }): Promise<ThreadMessage[]>;
  setNickname(input: { sessionId: string; name: string }): Promise<NicknameResult>;
}

/** The localized-string function the body receives (`I18n.T`). */
type TFunc = (key: string, args?: Record<string, any>) => string;

/** One participant of a conversation group, as the list row renders it (groups.ts). */
interface GroupParticipant {
  id: string;
  /** `agent (model) - title` label, mirrored from the server's identity. */
  label: string;
  /** Project name (directory basename); "" when unknown. */
  project: string;
}

/** A conversation group: the participant pair, metadata and activity counters (groups.ts). */
interface ConversationGroup {
  /** Sorted participant ids joined with "|". */
  key: string;
  participants: GroupParticipant[];
  /** Messages addressed to the viewer that the viewer has not read. */
  unread: number;
  /** Newest createdAt in the group (ISO). */
  lastAt: string;
  /** Message count in the group. */
  count: number;
  /** Whether the group's newest message was sent without expecting a reply. */
  noReply: boolean;
}