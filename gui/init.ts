// Threads window half (Psychoscript) — skeleton.
//
// The direct-chat GUI lands in step 7 (sidebar entry + overlay + bubbles).
// This skeleton verifies the tsc CommonJS build and the contract typing:
// `require`/`module.exports` are ambient-typed by opencode.d.ts, and the
// contract types (PluginLibrary, WindowContext, …) are ambient globals.
const plugin = require("@opencode/plugin");

module.exports = plugin.defineWindow((ctx) => {
  void ctx;
});