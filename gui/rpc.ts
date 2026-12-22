/**
 * Threads RPC over the Psychoscript contract: every read goes to the bound
 * server's threads plugin through `Server.RpcAsync` (rpcId `opencode.threads`).
 * The window never opens threads.db — the server plugin owns it, same pattern
 * as the memory/plans panels. The RPC envelope is `{ input }` -> `{ output }`;
 * RpcAsync may or may not unwrap `output`, so we unwrap defensively (no threads
 * output has an `output` key of its own).
 */

// The desktop GUI loader parses these .ts sources with an erasable-syntax-only
// transpiler and rejects `export =` (it accepts `export default` /
// `module.exports =`). The IIFE keeps every top-level name file-local, so tsc
// (CommonJS, no module syntax -> scripts) sees no cross-file collisions and the
// emitted CommonJS keeps the `module.exports` shape the host expects.
(function () {
const RPC_ID = "opencode.threads";

/**
 * Build the threads RPC client for the chat.
 * @param Server the Server service
 * @param getServer the bound server key (or null to use the window's active server)
 * @param getDirectory the request-location scope (the routed session's directory)
 */
function createRpc(
  Server: ServerService,
  getServer: () => string | null,
  getDirectory: () => string | null,
): ThreadsRpcClient {
  async function call(method: string, input: unknown): Promise<unknown> {
    const server = getServer();
    const directory = getDirectory ? getDirectory() : null;
    const options: ServerRequestOptions = {};
    if (server) options.server = server;
    if (directory) options.directory = directory;
    const res = await Server.RpcAsync(
      RPC_ID,
      method,
      input,
      Object.keys(options).length > 0 ? options : undefined,
    );
    if (!res.ok) {
      throw new Error(res.error || `threads RPC ${method} failed (HTTP ${res.status})`);
    }
    let json: unknown = res.json;
    if (json && typeof json === "object" && Object.prototype.hasOwnProperty.call(json, "output")) {
      json = (json as { output: unknown }).output;
    }
    return json;
  }
  return {
    timeline: (input) => call("timeline", input) as Promise<ThreadMessage[]>,
    setNickname: (input) => call("setNickname", input) as Promise<NicknameResult>,
  };
}

/** Human-readable message for a caught RPC error. */
function rpcErrorMessage(e: unknown): string {
  if (e && typeof e === "object") {
    const message = (e as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return String(e);
}

module.exports = { createRpc, rpcErrorMessage, RPC_ID };
})();