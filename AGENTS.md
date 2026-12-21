# AGENTS.md — working on `opencode-threads`

Agent-facing operating notes: how to build, typecheck, test, and how the running
OpenCode service hot-reloads the plugin. Read `README.md` for product docs.

## What this is

`opencode-threads` is a self-contained OpenCode (V2) plugin for direct
communication between agent sessions:

- **Tools** — direct messaging under the `threads` namespace
  (`threads.send`, `threads.sessions`, `threads.inbox`, `threads.log`).
  Defined in `threads.ts`, registered in `index.ts`.
- **GUI** — a Psychoscript window half (`./gui-experimental`): a global chat
  over the same SQLite `threads.db`. Entry `gui/dist/init.js`, built from
  `gui/*.ts` by `tsc` (CommonJS).
- **RPC** — `opencode.threads` (`ctx.rpc.register`): the GUI's data layer over
  the server's store.

Phase 1 is **threadless**: no threads, topics or groups. Phase 2 (explicit
threads with declared topics, multiparty) is a separate evolution; Phase 1
messages stay as they are.

Everything reads/writes a single SQLite DB **directly** via `node:sqlite`
(in-process, synchronous). There is **no external CLI**.

## Repo layout

```
index.ts                 Plugin.define id "threads": registers tools, RPC, hooks
threads.ts               tool definitions (send/sessions/inbox/log)
src/store.ts             SHARED data layer: node:sqlite, schema, migrations, SQL.
                         Used by the tools and by the server RPC.
src/notifications.ts     PT-BR / EN-US notices and errors (server i18n)
src/rpc.ts               server RPC handlers (opencode.threads)
gui/init.ts              ./gui-experimental entry → defineWindow (built to gui/dist/init.js)
gui/rpc.ts               Server.RpcAsync client (rpcId opencode.threads)
gui/body.ts              the chat UI (bubbles, list, citations)
gui/locales/br.json      PT-BR copy
gui/locales/en.json      EN-US copy (fallback)
gui/plugin.toml          Psychoscript manifest (contract 1.21, entry gui/dist/init.js)
test/                    bun tests
gui/dist/                BUILT GUI artifact (gitignored) — what the service loads
```

## Hard rules (do not violate)

- **UI copy is PT-BR; code is English.** Localized strings go through `I18n.T`
  in the GUI (`gui/locales/*.json`) and through `src/notifications.ts` on the
  server. Never hardcode a displayed string in a single language.
- **Every message the plugin displays — UI copy, toasts, synthetic/session
  messages — must exist in PT-BR and EN-US, with EN-US as the fallback.**
- **Never read OpenCode's `opencode.db` directly.** The GUI sources app data
  (sessions, projects) from the official `ctx.client.*` / host services only.
- **Do not write data inside the repo.** All DB writes go to `threads.db`
  (see "Live paths"). Override with `$THREADS_DB` for isolated work.
- **Threadless Phase 1.** No thread column, no topic, no groups. `replyTo` is a
  pure citation of a message, never thread inheritance. Phase 2 adds threads by
  additive migration only.
- **Prefix-cache safe.** Nothing dynamic goes into `system`: the wake notice
  lives in the history (synthetic) and the agent pulls by tool. The only
  injection is the STATIC guidance block (`src/inject.ts`,
  `THREADS_SYSTEM_NOTE`), pushed byte-identical in `context` AND `compaction`
  (the compaction request shares the agent-loop system; divergence re-prefills
  the whole conversation). `test/inject.test.ts` enforces the contract.
- **Wake is immediate.** Every send wakes the recipient via
  `ctx.session.synthetic({ resume: true })` (fallback `prompt` + `queue`), with
  coalescence when the session is busy.
- **Guards.** `noReply` (unidirectional by intent) + rate cap (30/min per
  session). Auto-send and auto-invite are rejected.
- **Tool descriptions fit the Code Mode catalog budget.** Keep every tool and
  namespace description ≤110 chars with the load-bearing sentence first;
  parameter descriptions stay ≤6 words. A test enforces both.
- **The GUI never opens the DB in the renderer.** It calls the server plugin's
  RPC (`opencode.threads`) with the routed session's server.

## GUI contract (Psychoscript)

The window half is CommonJS (`require`/`module.exports`), typed by the ambient
declarations in `@opencode/plugin/gui-experimental/opencode.d.ts` (`require`,
`module`, `exports`, and the contract types as globals). Pattern (see
`gui/init.ts` and the notes/memory plugins):

```ts
const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
module.exports = plugin.defineWindow((ctx) => {
  const { Sessions, Server, Servers, Store, Dialog, Layout, I18n } = ctx.services;
  // ctx.AddCommand / AddPanel / AddDialog / AddPopover / AddSlot
  // I18n.T(key, args) · Server.RpcAsync(rpcId, method, input, options)
  // Sessions.Routed() · Sessions.RoutedChanged.Connect · Server.Connected.Connect
  // Layout.OpenPanel / PanelState · Dialog.Open / Close / IsOpen
  // Store.Value(key, default) · ctx.CreateSignal() · ctx.BindHotState(save, load)
  // task.spawn(...) · view.Handler(cb) · view.Memo(key, version, build)
});
```

The sidebar entry lands via `ctx.AddSlot` — which of `sidebar.header` /
`sidebar.section` / `sidebar.footer` renders below **Automation** is mapped
empirically on the desktop (probe + screenshot), not documented in the contract.

## Build

Run from the plugin directory (`plugins/threads/`):

```bash
npm install --legacy-peer-deps   # once
bun run gui:build                # esbuild bundle → gui/dist/init.js (single CJS file)
```

`gui:build` bundles with esbuild (`--format=cjs`, `@opencode/plugin` and
`@opencode/ui` external): the desktop GUI VM resolves only host modules and
relative paths, so `opencode-shared/gui-psychoscript` must be inlined at build
time, never `require`d at runtime. Because the package is `type: module`,
`gui/package.json` and `gui/dist/package.json` (written by the build) declare
`type: commonjs` so esbuild treats the sources and the outfile as CJS. After
any `npm install` in this directory, re-link `opencode-shared` to the working
tree (`ln -s ../../../shared node_modules/opencode-shared`): the install
replaces the symlink with a git tarball that lacks local changes.

There is no separate "server" build — the tools (`index.ts`/`threads.ts`/
`src/store.ts`) are consumed as TypeScript directly by the Bun runtime.

## Typecheck

Two independent typechecks, both clean before committing:

```bash
bun run typecheck      # tsc --noEmit → index.ts + threads.ts + src/**
bun run typecheck:gui  # tsc -p gui/tsconfig.json --noEmit → gui/**
```

From the parent `opencode-tools/`, `bun run typecheck` typechecks
`plugins/**/*.ts` (the `.ts` files only).

## Tests

Run from the parent `opencode-tools/`:

```bash
bun test plugins/threads/test
```

Uses `bun test` (Bun's built-in runner). Keep new logic in pure, testable
functions; the store and tools are the test targets.

## Hot reload (the dev loop)

The running OpenCode service watches this plugin. Rebuilding triggers a reload
automatically:

```
edit gui/*.ts  →  bun run typecheck:gui  →  bun run gui:build  →  service reloads
```

Confirm in `~/.local/share/opencode/log/opencode.log`:
- `"loading plugin" ... plugins/threads` = reloaded OK.
- Any `level=ERROR`/`WARN` after the rebuild = something broke — read it.

The server half (`index.ts`/`src/**`) needs a service restart to pick up changes.

## Git workflow (two-part)

`plugins/threads` is a **git submodule** (its own repo, `opencode-threads`); the
parent `opencode-tools` tracks the pointer. Never commit on `main`: branch,
commit, merge only after approval, delete the branch (local and origin).

1. Commit on the **submodule** branch first (`plugins/threads`, origin
   `opencode-threads`).
2. On approval, merge/push `main` here, delete the branch; then bump the pointer
   on a **parent** branch (`git add plugins/threads`), re-pointing at this repo's
   new `main` tip, and merge/push the parent last.

## Live paths (debugging)

| Thing | Path |
|---|---|
| Threads DB | `~/.local/share/opencode/threads/threads.db` (override: `$THREADS_DB`) |
| OpenCode DB (sessions/projects) | `~/.local/share/opencode/opencode.db` — **context only, do NOT read directly** |
| OpenCode log | `~/.local/share/opencode/log/opencode.log` |
| Plugin install (symlink) | `~/.config/opencode/plugins/threads` → this repo |

Point `$THREADS_DB` at a throwaway file to exercise the DB without touching the
real one.

## Quick checklist for a change

1. Edit the code (keep UI strings in `gui/locales/*.json` / `src/notifications.ts`).
2. `bun run typecheck` (server) and `bun run typecheck:gui` (GUI) — both clean.
3. `bun run gui:build` if you touched the GUI.
4. Confirm a clean reload in the opencode log.
5. Run `bun test plugins/threads/test` from the parent if logic/DB changed.
6. Validate UI in the desktop (mandatory for UI): parent `AGENTS.md` §
   "Validating plugin UI in the OpenCode desktop" + the `opencode-desktop` skill.
7. Commit on a submodule branch, bump the pointer on a parent branch; merge both
   only after approval, deleting each branch.