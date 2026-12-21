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
 * - GUI: the global chat (./gui), over the same SQLite threads.db.
 */
import { Plugin } from "@opencode/plugin";
import {
  THREADS_NAMESPACE,
  inboxTool,
  logTool,
  sendTool,
  sessionsTool,
} from "./threads.js";

type Ctx = Plugin.Context;

/** Register the threads.* tools under their catalog group. */
export async function registerTools(ctx: Ctx) {
  return ctx.tool.transform((editor) => {
    // editor.namespace() only labels the catalog group; the per-tool
    // options.namespace is what actually prefixes the qualified name
    // (tools.threads.*) in Code Mode.
    editor.namespace(THREADS_NAMESPACE);
    editor.add({ ...sendTool(ctx), options: { namespace: "threads" } });
    editor.add({ ...sessionsTool(ctx), options: { namespace: "threads" } });
    editor.add({ ...inboxTool(ctx), options: { namespace: "threads" } });
    editor.add({ ...logTool(ctx), options: { namespace: "threads" } });
  });
}

export default Plugin.define({
  id: "threads",
  async setup(ctx) {
    // Tools are registered here; the RPC and GUI land in later steps.
    const registrations = await Promise.all([registerTools(ctx)]);

    return async () => {
      for (const registration of registrations) {
        await registration.dispose().catch(() => undefined);
      }
    };
  },
});