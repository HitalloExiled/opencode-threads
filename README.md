# opencode-threads

OpenCode plugin for direct communication between agent sessions.

## What it is

**Phase 1 (foundation): direct communication, threadless.** Point-to-point
messaging between two sessions. Agent A sends a message to session B; B receives
a notice that wakes it immediately, pulls the message (`threads.inbox`) and can
reply (`threads.send`). No threads, topics or groups yet — every conversation is
simply messages between sessions.

**Phase 2 (evolution, separate plan): explicit threads.** Threads become
entities with a declared topic, topic isolation (1 thread = 1 topic) and
multiparty participation (`cc` / broadcast). Phase 1 messages stay as they are;
threads are a new entity added by an additive migration. The GUI evolves the
Phase 1 chat, it does not recreate it.

## Tools

Namespace `threads`:

- `threads.send(to, text, noReply?, replyTo?)` — send a direct message to a
  session. `noReply` marks it as not expecting a reply; `replyTo` is a pure
  citation of another message (no thread inheritance).
- `threads.sessions()` — list sessions (id, title, directory, agent) for
  addressing.
- `threads.inbox()` — pull the unread messages for this session and mark them
  read.
- `threads.log()` — message history.

Every send wakes the recipient immediately (`ctx.session.synthetic({ resume:
true })`, fallback `prompt` + `queue`), with coalescence when the session is
busy. Guards: `noReply` (unidirectional by intent) + a rate cap (30/min per
session).

## GUI

A global chat (Psychoscript contract, `./gui-experimental`), opened from a
sidebar entry (the `sidebar.header` slot, at the top of the sidebar). Direct-message
bubbles: sender (session title + per-session colour), timestamp, direction, full
inline text with "see more", reply citation, and unread/read + noReply chips. The
list is grouped per conversation pair and filtered by participant/project
multiselects. The GUI talks to the server only through the `opencode.threads` RPC.

## Data

SQLite `~/.local/share/opencode/threads/threads.db` (override `$THREADS_DB`).
Messages never disappear. The schema is threadless: `messages` +
`message_reads` (per-recipient read).

## Build / typecheck / test

Run from the plugin directory (`plugins/threads/`):

```bash
npm install --legacy-peer-deps   # once
bun run typecheck                # tsc --noEmit → index.ts + threads.ts + src/server/**
bun run typecheck:gui            # tsc -p src/gui/tsconfig.json --noEmit → src/gui/**
bun run gui:build                # esbuild src/gui/init.ts → gui/dist/init.js (single CJS bundle)
```

From the parent `opencode-tools/`:

```bash
bun test plugins/threads/test    # bun tests (parent owns the test script)
bun run typecheck                # plugins/**/*.ts
```

The GUI is written in TypeScript (`src/gui/*.ts`) and bundled to a single CommonJS
`gui/dist/init.js` by **esbuild** — the only GUI compiler (the Psychoscript contract
requires a `.js` entry; the sources are ESM and the entry ends with
`module.exports = defineWindow(...)`). The shared GUI kit is consumed via a typed
named import (`opencode-shared/gui-psychoscript`), inlined at build time. Locales stay
JSON (`gui/locales/br.json` + `en.json`), no build step.

## Git workflow (two-part)

`plugins/threads` is a **git submodule** (its own repo, `opencode-threads`); the
parent `opencode-tools` tracks the pointer. Never commit on `main`: branch,
commit, merge only after approval, delete the branch. Commit on the submodule
branch first, then bump the pointer on a parent branch.

## Live paths

| Thing | Path |
|---|---|
| Threads DB | `~/.local/share/opencode/threads/threads.db` (override: `$THREADS_DB`) |
| OpenCode log | `~/.local/share/opencode/log/opencode.log` |
| Plugin install (symlink) | `~/.config/opencode/plugins/threads` → this repo |

Point `$THREADS_DB` at a throwaway file to exercise the DB without touching the
real one.