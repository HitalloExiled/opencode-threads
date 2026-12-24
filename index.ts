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
 * - RPC: `opencode.threads` serves the GUI chat over the same threads.db.
 * - GUI: the global chat (./gui), over the same SQLite threads.db.
 */
import { Plugin } from "@opencode/plugin";
import { onThreadChange } from "./src/server/events.js";
import { onCompaction, onContext } from "./src/server/inject.js";
import { createRpcHandlers, ThreadsRpc } from "./src/server/rpc.js";
import {
  THREADS_NAMESPACE,
  inboxTool,
  logTool,
  renameTool,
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
    editor.add({ ...renameTool(ctx), options: { namespace: "threads" } });
  });
}

export default Plugin.define({
  id: "threads",
  async setup(ctx) {
    // RPC first: tool writes publish through its `changed` event, so the bus
    // listener must exist before anything can write.
    const rpcRegistration = await ctx.rpc.register(ThreadsRpc, createRpcHandlers(ctx));
    const offThreadChange = onThreadChange((change) => {
      void rpcRegistration.events.emit("changed", change).catch(() => undefined);
    });

    const registrations = await Promise.all([registerTools(ctx)]);

    // Static guidance block so the agent answers direct messages naturally
    // (wake → pull → reply as a peer). The compaction request is built with the
    // SAME system as the agent loop: both hooks push byte-identical text, or the
    // provider re-prefills the whole conversation (prefix-cache contract).
    const contextHook = await ctx.session.hook("context", (event) => onContext(event));
    const compactionHook = await ctx.session.hook("compaction", (event) => onCompaction(event));

    return async () => {
      offThreadChange();
      await compactionHook.dispose().catch(() => undefined);
      await contextHook.dispose().catch(() => undefined);
      await rpcRegistration.dispose().catch(() => undefined);
      for (const registration of registrations) {
        await registration.dispose().catch(() => undefined);
      }
    };
  },
});