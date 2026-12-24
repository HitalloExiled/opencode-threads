/**
 * threads store — the single data layer behind the `threads.*` server tools and
 * the GUI RPC (`opencode.threads`).
 *
 * Phase 1 is **threadless**: messages between sessions, no thread column, no
 * topic, no groups. It reads AND writes `threads.db` directly (no external
 * CLI): the schema and migrations are applied on first open (idempotent, gated
 * by `PRAGMA user_version`), and every mutation is plain SQL. Messages never
 * disappear.
 *
 * SQLite access goes through the runtime's built-in `node:sqlite`
 * (`DatabaseSync`): in-process, synchronous. Bun, the Electron main process and
 * plain Node all ship it, so there is a single backend everywhere.
 *
 * Errors are returned as machine-readable codes (never display strings): the
 * tool layer localizes them through `src/server/notifications.ts` (PT-BR + EN-US).
 */

import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/* ------------------------------------------------------------------ */
/* DB path                                                             */
/* ------------------------------------------------------------------ */

function expanduser(p: string): string {
  return p.startsWith("~") ? p.replace("~", homedir()) : p
}

export function threadsDbPath(): string {
  const override = process.env.THREADS_DB
  if (override) return expanduser(override)
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  return join(dataHome, "opencode", "threads", "threads.db")
}

/* ------------------------------------------------------------------ */
/* Minimal synchronous DB interface (node:sqlite shaped)               */
/* ------------------------------------------------------------------ */

export type DbStatement = {
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): { changes: number; lastInsertRowid: number }
}

export type Db = {
  prepare(sql: string): DbStatement
  close?(): void
}

type NativeStatement = {
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
}

type NativeDatabase = {
  prepare(sql: string): NativeStatement
  exec(sql: string): void
  close(): void
}

type NativeModule = {
  DatabaseSync?: new (path: string, options?: { timeout?: number }) => NativeDatabase
  default?: { DatabaseSync?: new (path: string, options?: { timeout?: number }) => NativeDatabase }
}

/**
 * Open the database through the runtime's built-in `node:sqlite`.
 * `timeout` makes concurrent access wait instead of failing with `SQLITE_BUSY`.
 */
async function nativeDb(path: string): Promise<Db> {
  const mod = (await import("node:sqlite")) as NativeModule
  const Database = mod.DatabaseSync ?? mod.default?.DatabaseSync
  if (typeof Database !== "function") {
    throw new Error("node:sqlite does not expose DatabaseSync")
  }

  const db = new Database(path, { timeout: 5000 })

  return {
    prepare(sql: string) {
      const statement = db.prepare(sql)
      return {
        get(...params: unknown[]) {
          return statement.get(...params) ?? undefined
        },
        all(...params: unknown[]) {
          return statement.all(...params)
        },
        run(...params: unknown[]) {
          const r = statement.run(...params)
          return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
        },
      } satisfies DbStatement
    },
    close() {
      db.close()
    },
  }
}

/* ------------------------------------------------------------------ */
/* Schema (threadless; idempotent via IF NOT EXISTS)                   */
/* ------------------------------------------------------------------ */

const BASE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_session TEXT NOT NULL,
    to_session TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'sent',
    no_reply INTEGER NOT NULL DEFAULT 0,
    reply_to INTEGER,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_to ON messages(to_session, id)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_session, id)`,
  `CREATE TABLE IF NOT EXISTS message_reads (
    message_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    read_at TEXT NOT NULL,
    PRIMARY KEY (message_id, session_id)
  )`,
  // Creative nicknames (s11): one per session, tied to the session id; the
  // identity label falls back to `agent (model) - title` when absent.
  `CREATE TABLE IF NOT EXISTS nicknames (
    session_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
]

export const SCHEMA_VERSION = 2

function apply(db: Db, statements: readonly string[]): void {
  for (const sql of statements) db.prepare(sql).run()
}

export function initSchema(db: Db): void {
  apply(db, BASE_SCHEMA)
  db.prepare(`PRAGMA user_version = ${SCHEMA_VERSION}`).run()
}

/* ------------------------------------------------------------------ */
/* Connection (memoized)                                               */
/* ------------------------------------------------------------------ */

export type Store = { db: Db; driver: "native" }

let storePromise: Promise<{ store: Store | null; reason: string }> | null = null

function openDbPath(): string {
  const path = threadsDbPath()
  const parent = path.slice(0, path.lastIndexOf("/"))
  if (parent) mkdirSync(parent, { recursive: true })
  return path
}

async function openStore(): Promise<{ store: Store | null; reason: string }> {
  try {
    const db = await nativeDb(openDbPath())
    initSchema(db)
    return { store: { db, driver: "native" }, reason: "" }
  } catch (err) {
    return {
      store: null,
      reason:
        `sqlite unavailable (node:sqlite): ` +
        (err instanceof Error ? err.message : String(err)),
    }
  }
}

export function getStore(): Promise<{ store: Store | null; reason: string }> {
  if (storePromise === null) storePromise = openStore()
  return storePromise
}

/**
 * Opens a store at an explicit path, bypassing the `$THREADS_DB` cache. Used by
 * tests that need an isolated database independent of the process-wide store.
 */
export async function openStoreAt(path: string): Promise<Store> {
  const parent = path.slice(0, path.lastIndexOf("/"))
  if (parent) mkdirSync(parent, { recursive: true })
  const db = await nativeDb(path)
  initSchema(db)
  return { db, driver: "native" }
}

export async function requireStore(): Promise<Store> {
  const { store, reason } = await getStore()
  if (store === null) throw new Error(reason)
  return store
}

/* ------------------------------------------------------------------ */
/* Rows                                                                */
/* ------------------------------------------------------------------ */

export type MessageRow = {
  id: number
  from_session: string
  to_session: string
  text: string
  status: string
  /** 1 when the sender marked it as not expecting a reply. */
  no_reply: number
  /** Pure citation of another message id (no thread inheritance). */
  reply_to: number | null
  created_at: string
}

/** A message plus whether its recipient has read it (for the GUI timeline). */
export type TimelineRow = MessageRow & { read: boolean }

function toMessageRow(row: Record<string, unknown>): MessageRow {
  return {
    id: Number(row.id),
    from_session: String(row.from_session),
    to_session: String(row.to_session),
    text: String(row.text),
    status: String(row.status),
    no_reply: Number(row.no_reply),
    reply_to: row.reply_to == null ? null : Number(row.reply_to),
    created_at: String(row.created_at),
  }
}

export function loadMessage(db: Db, id: number): MessageRow | undefined {
  const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined
  return row ? toMessageRow(row) : undefined
}

/* ------------------------------------------------------------------ */
/* Timestamps + guards                                                 */
/* ------------------------------------------------------------------ */

/** ISO-8601 UTC: unambiguous and lexicographically ordered (rate window). */
export function nowTimestamp(): string {
  return new Date().toISOString()
}

/** Max messages a single session may send per rate window. */
export const RATE_LIMIT = 30
/** Rate window in milliseconds (one minute). */
export const RATE_WINDOW_MS = 60_000
/** Hard cap on a single message body. */
export const MAX_TEXT_LENGTH = 4000
/** Hard cap on a nickname (creative identity, one per session). */
export const MAX_NICKNAME_LENGTH = 32

export type StoreError = "rate_limited" | "empty_text" | "text_too_long"

/** True when `fromSession` already sent RATE_LIMIT messages in the window. */
export function rateLimited(db: Db, fromSession: string): boolean {
  const cutoff = new Date(Date.now() - RATE_WINDOW_MS).toISOString()
  const row = db
    .prepare("SELECT COUNT(*) AS c FROM messages WHERE from_session = ? AND created_at >= ?")
    .get(fromSession, cutoff) as { c?: number } | undefined
  return ((row?.c ?? 0) as number) >= RATE_LIMIT
}

/* ------------------------------------------------------------------ */
/* Write: enqueue                                                      */
/* ------------------------------------------------------------------ */

export type EnqueueInput = {
  fromSession: string
  toSession: string
  text: string
  noReply?: boolean
  replyTo?: number
}

export type EnqueueResult =
  | { ok: true; message: MessageRow }
  | { ok: false; error: StoreError }

export function enqueue(db: Db, input: EnqueueInput): EnqueueResult {
  const text = input.text
  if (!text.trim()) return { ok: false, error: "empty_text" }
  if (text.length > MAX_TEXT_LENGTH) return { ok: false, error: "text_too_long" }
  if (rateLimited(db, input.fromSession)) return { ok: false, error: "rate_limited" }

  const createdAt = nowTimestamp()
  const info = db
    .prepare(
      `INSERT INTO messages (from_session, to_session, text, status, no_reply, reply_to, created_at)
       VALUES (?, ?, ?, 'sent', ?, ?, ?)`
    )
    .run(
      input.fromSession,
      input.toSession,
      text,
      input.noReply ? 1 : 0,
      input.replyTo ?? null,
      createdAt
    )
  const id = Number(info.lastInsertRowid)
  const message = loadMessage(db, id)
  if (!message) return { ok: false, error: "empty_text" }
  return { ok: true, message }
}

/* ------------------------------------------------------------------ */
/* Read: inbox (pull unread, mark read)                                */
/* ------------------------------------------------------------------ */

/**
 * Pulls the unread messages addressed to `sessionID` and marks them read, in a
 * single transaction. Returns them oldest-first (chat order).
 */
export function pull(db: Db, sessionID: string): MessageRow[] {
  const rows = db
    .prepare(
      `SELECT m.* FROM messages m
       WHERE m.to_session = ?
         AND NOT EXISTS (
           SELECT 1 FROM message_reads r
           WHERE r.message_id = m.id AND r.session_id = m.to_session
         )
       ORDER BY m.id ASC`
    )
    .all(sessionID) as Array<Record<string, unknown>>

  const messages = rows.map(toMessageRow)
  if (messages.length === 0) return []

  const readAt = nowTimestamp()
  try {
    db.prepare("BEGIN").run()
    const ins = db.prepare(
      "INSERT OR IGNORE INTO message_reads (message_id, session_id, read_at) VALUES (?, ?, ?)"
    )
    for (const m of messages) ins.run(m.id, sessionID, readAt)
    db.prepare("COMMIT").run()
  } catch (err) {
    try {
      db.prepare("ROLLBACK").run()
    } catch {
      /* best effort */
    }
    throw err
  }
  return messages
}

/** Number of unread messages addressed to `sessionID` (GUI badge). */
export function unreadCount(db: Db, sessionID: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM messages m
       WHERE m.to_session = ?
         AND NOT EXISTS (
           SELECT 1 FROM message_reads r
           WHERE r.message_id = m.id AND r.session_id = m.to_session
         )`
    )
    .get(sessionID) as { c?: number } | undefined
  return Number(row?.c ?? 0)
}

/** Marks a single message read for `sessionID` (idempotent). */
export function markRead(db: Db, messageID: number, sessionID: string): void {
  db
    .prepare(
      "INSERT OR IGNORE INTO message_reads (message_id, session_id, read_at) VALUES (?, ?, ?)"
    )
    .run(messageID, sessionID, nowTimestamp())
}

/* ------------------------------------------------------------------ */
/* Read: history + timeline                                            */
/* ------------------------------------------------------------------ */

/**
 * Message history involving `sessionID` (as sender or recipient), or all
 * messages when `sessionID` is omitted. Newest-first, capped by `limit`.
 */
export function log(db: Db, opts: { sessionID?: string; limit?: number } = {}): MessageRow[] {
  const limit = opts.limit ?? 50
  const rows =
    opts.sessionID != null
      ? (db
          .prepare(
            `SELECT * FROM messages
             WHERE from_session = ? OR to_session = ?
             ORDER BY id DESC LIMIT ?`
          )
          .all(opts.sessionID, opts.sessionID, limit) as Array<Record<string, unknown>>)
      : (db
          .prepare("SELECT * FROM messages ORDER BY id DESC LIMIT ?")
          .all(limit) as Array<Record<string, unknown>>)
  return rows.map(toMessageRow)
}

/**
 * The GUI timeline: every message oldest-first with the recipient's read flag
 * (Phase 1 is 1-a-1, so the recipient is `to_session`). Capped by `limit`
 * (newest kept).
 */
export function timeline(db: Db, opts: { limit?: number } = {}): TimelineRow[] {
  const limit = opts.limit ?? 200
  const rows = db
    .prepare(
      `SELECT m.*, (r.message_id IS NOT NULL) AS read
       FROM messages m
       LEFT JOIN message_reads r
         ON r.message_id = m.id AND r.session_id = m.to_session
       ORDER BY m.id DESC LIMIT ?`
    )
    .all(limit) as Array<Record<string, unknown>>
  return rows
    .map((row) => ({ ...toMessageRow(row), read: row.read === 1 || row.read === true }))
    .reverse()
}

/* ------------------------------------------------------------------ */
/* Nicknames (creative identity, one per session)                      */
/* ------------------------------------------------------------------ */

/** Sets (or replaces) the nickname of `sessionID`. */
export function setNickname(db: Db, sessionID: string, name: string): void {
  db
    .prepare(
      `INSERT OR REPLACE INTO nicknames (session_id, name, updated_at) VALUES (?, ?, ?)`
    )
    .run(sessionID, name, nowTimestamp())
}

/** Removes the nickname of `sessionID` (idempotent); the identity falls back. */
export function deleteNickname(db: Db, sessionID: string): void {
  db.prepare("DELETE FROM nicknames WHERE session_id = ?").run(sessionID)
}

/** Every session id → nickname (empty when none is set). */
export function nicknameMap(db: Db): Map<string, string> {
  const rows = db.prepare("SELECT session_id, name FROM nicknames").all() as Array<
    Record<string, unknown>
  >
  const map = new Map<string, string>()
  for (const row of rows) map.set(String(row.session_id), String(row.name))
  return map
}