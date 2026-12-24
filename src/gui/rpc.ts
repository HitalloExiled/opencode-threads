/**
 * Threads RPC over the Psychoscript contract: every read goes to the bound
 * server's threads plugin through `Server.RpcAsync` (rpcId `opencode.threads`).
 * The window never opens threads.db — the server plugin owns it, same pattern
 * as the memory/plans panels. The RPC envelope is `{ input }` -> `{ output }`;
 * RpcAsync may or may not unwrap `output`, so we unwrap defensively (no threads
 * output has an `output` key of its own).
 *
 * ESM source bundled by esbuild into gui/dist/init.js; the Psychoscript VM loads
 * only that bundle, so plain ESM exports are fine (no `export =`, no IIFE).
 */

export const RPC_ID = "opencode.threads";

/**
 * Build the threads RPC client for the chat.
 * @param Server the Server service
 * @param getServer the bound server key (or null to use the window's active server)
 * @param getDirectory the request-location scope (the routed session's directory)
 */
export function createRpc(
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
export function rpcErrorMessage(e: unknown): string {
  if (e && typeof e === "object") {
    const message = (e as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return String(e);
}