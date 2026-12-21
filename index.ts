/**
 * threads plugin — direct communication between agent sessions.
 *
 * Phase 1 (foundation): point-to-point messaging, threadless. Agent A sends a
 * message to session B; B receives a notice that wakes it immediately, pulls
 * the message (`threads.inbox`) and can reply (`threads.send`). Phase 2
 * (explicit threads with declared topics, multiparty) is a separate evolution
 * over this foundation; Phase 1 messages stay as they are.
 *
 * - Code Mode: tools.threads.send / tools.threads.sessions / tools.threads.inbox
 *   / tools.threads.log (one "threads" group in the catalog).
 * - Regular sessions: the underscored names (threads_send, …) keep matching
 *   existing permission rules.
 * - GUI: the global chat (./gui-experimental), over the same SQLite threads.db.
 */
import { Plugin } from "@opencode/plugin";

export default Plugin.define({
  id: "threads",
  async setup(ctx) {
    // Tools, RPC and session hooks are registered in the steps that follow
    // (store, tools, notifications, RPC). This skeleton verifies the plugin
    // loads and disposes cleanly.
    void ctx;
    return async () => {};
  },
});