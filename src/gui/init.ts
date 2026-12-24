/**
 * Threads window half (Psychoscript): the global chat. A sidebar entry opens
 * the overlay dialog; the dialog renders the direct-message timeline (body.ts)
 * over the server's `opencode.threads` RPC (rpc.ts). One implementation per
 * surface keeps the chat in one place; this file wires it to the host, the load
 * triggers and the locale.
 *
 * The dialog title is static, so it is re-registered on locale change
 * (withdraw + re-add, the official pattern). The sidebar slot has a dynamic
 * render and is registered once.
 *
 * ESM sources bundled by esbuild into the single gui/dist/init.js the
 * Psychoscript VM loads. The entry keeps the contract shape — `module.exports =
 * defineWindow(...)` (the host reads module.exports directly, no default
 * unwrap). Host modules are named imports (external -> bare require, no
 * interop wrapper).
 */
import { defineWindow } from "@opencode/plugin";
import { icon, row, text } from "@opencode/ui";

import { createRpc } from "./rpc";
import { createChatBody } from "./body";

module.exports = defineWindow((ctx) => {
  const { Sessions, Server, Servers, Dialog, I18n } = ctx.services;

  const T: TFunc = (key, args) => I18n.T(key, args);

  /* ---------- bound server ---------- */

  // The chat talks to the server that runs the threads plugin: the routed
  // session's server, else the window's current server, else the default.
  function getServer(): string | null {
    const routed = Sessions.Routed();
    if (routed) return routed.serverId;
    return Servers.Current() ?? null;
  }

  function getDirectory(): string {
    const routed = Sessions.Routed();
    return routed ? routed.directory ?? "" : "";
  }

  /* ---------- chat body ---------- */

  const api = createRpc(Server, getServer, getDirectory);
  const body = createChatBody({ ctx, api, T });

  /* ---------- registration ---------- */

  let chatReg: Contribution | null = null;

  function register(): void {
    // Keep the chat open across a locale change: remember, withdraw, re-add,
    // reopen. The body's loaded messages live in its closure, so no reload.
    const wasOpen = chatReg != null && Dialog.IsOpen("chat");
    if (chatReg != null) chatReg.Withdraw();
    chatReg = ctx.AddDialog({
      id: "chat",
      title: T("chat.title"),
      size: "fullscreen",
      render: (view) => body.render(view),
      onDismiss: () => {
        Dialog.Close();
      },
    });
    if (wasOpen) Dialog.Open("chat");
  }

  register();
  I18n.Changed.Connect(() => {
    register();
  });

  /* ---------- sidebar entry ---------- */

  // A row in the sidebar that opens the global Threads overlay. The slot and
  // the label were mapped/renamed on the desktop (s10, Rafael).
  ctx.AddSlot({
    id: "sidebar-entry",
    // Empirical (desktop 2.6.4, layout=Sidebar, mapped on screen in s10):
    // sidebar.section renders at the TOP of the section group (above
    // Automations) and `order` does not move it against the built-in items;
    // sidebar.footer lands at the window bottom. Rafael chose sidebar.header
    // (the top strip) for the entry.
    at: "sidebar.header",
    render: (view) =>
      row(
        { w: "full", gap: 8, align: "center", py: 6, px: 8, radius: 6, hover: "surface-hover", press: "surface-press" },
        {
          key: "threads-sidebar-entry",
          focusable: true,
          label: T("sidebar.label"),
          help: T("sidebar.help"),
          onPress: view.Handler(() => {
            Dialog.Open("chat");
            void body.load();
          }),
        },
        [
          // Plugin-owned icon (gui/icons/threads.svg wins over the app's,
          // contract 1.21): two bubbles = direct messages between sessions.
          icon("threads", { size: 14, color: "text-weak" }),
          text(T("sidebar.label"), { size: 13, color: "text-base" }),
        ],
      ),
  });

  /* ---------- load triggers ---------- */

  // Refresh the chat while it is open when the routing or the server
  // connection changes. Opening the chat (sidebar entry) loads it directly.
  Sessions.RoutedChanged.Connect(() => {
    if (Dialog.IsOpen("chat")) void body.load();
  });

  Server.Connected.Connect(() => {
    if (Dialog.IsOpen("chat")) void body.load();
  });
});