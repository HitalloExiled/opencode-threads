/**
 * Store tests — the threadless data layer (src/server/store.ts).
 *
 * Runs against in-memory `node:sqlite` databases (same backend as production)
 * via `openStoreAt(":memory:")`, so the schema and migrations are exercised
 * exactly as they run on first open of a real `threads.db`. Each test gets a
 * fresh isolated database.
 */

import { describe, expect, test, beforeEach } from "bun:test";
import {
  deleteNickname,
  enqueue,
  initSchema,
  loadMessage,
  log,
  markRead,
  MAX_NICKNAME_LENGTH,
  nicknameMap,
  openStoreAt,
  pull,
  rateLimited,
  setNickname,
  timeline,
  unreadCount,
  MAX_TEXT_LENGTH,
  RATE_LIMIT,
  SCHEMA_VERSION,
  type Db,
  type Store,
} from "../src/server/store";

let store: Store;
let db: Db;

beforeEach(async () => {
  store = await openStoreAt(":memory:");
  db = store.db;
});

/** enqueue and assert success, returning the stored row. */
function ok(input: Parameters<typeof enqueue>[1]) {
  const result = enqueue(db, input);
  if (!result.ok) throw new Error(`expected ok, got ${result.error}`);
  return result.message;
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

describe("schema", () => {
  test("initSchema is idempotent and stamps the version", () => {
    initSchema(db);
    initSchema(db);
    const row = db.prepare("PRAGMA user_version").get() as { user_version?: number };
    expect(Number(row?.user_version ?? 0)).toBe(SCHEMA_VERSION);
  });

  test("messages has no thread column (Phase 1 is threadless)", () => {
    initSchema(db);
    const cols = db
      .prepare("PRAGMA table_info(messages)")
      .all() as Array<{ name?: string }>;
    const names = cols.map((c) => String(c.name ?? ""));
    expect(names).toContain("from_session");
    expect(names).toContain("to_session");
    expect(names).toContain("no_reply");
    expect(names).toContain("reply_to");
    expect(names.some((n) => n.includes("thread"))).toBe(false);
  });

  test("message_reads keys by (message_id, session_id)", () => {
    initSchema(db);
    const info = db.prepare("PRAGMA table_info(message_reads)").all() as Array<{
      name?: string;
      pk?: number;
    }>;
    const pk = info.filter((c) => (c.pk ?? 0) > 0).map((c) => String(c.name ?? ""));
    expect(pk.sort()).toEqual(["message_id", "session_id"]);
  });
});

/* ------------------------------------------------------------------ */
/* enqueue                                                             */
/* ------------------------------------------------------------------ */

describe("enqueue", () => {
  test("stores a message and reads it back", () => {
    const m = ok({ fromSession: "A", toSession: "B", text: "hello" });
    expect(m.from_session).toBe("A");
    expect(m.to_session).toBe("B");
    expect(m.text).toBe("hello");
    expect(m.status).toBe("sent");
    expect(m.no_reply).toBe(0);
    expect(m.reply_to).toBeNull();
    expect(loadMessage(db, m.id)?.text).toBe("hello");
  });

  test("persists noReply and replyTo", () => {
    const first = ok({ fromSession: "A", toSession: "B", text: "base" });
    const m = ok({ fromSession: "B", toSession: "A", text: "reply", noReply: true, replyTo: first.id });
    expect(m.no_reply).toBe(1);
    expect(m.reply_to).toBe(first.id);
  });

  test("rejects empty / whitespace-only text", () => {
    expect(enqueue(db, { fromSession: "A", toSession: "B", text: "" })).toEqual({ ok: false, error: "empty_text" });
    expect(enqueue(db, { fromSession: "A", toSession: "B", text: "   " })).toEqual({ ok: false, error: "empty_text" });
  });

  test("rejects text over the hard cap", () => {
    const long = "x".repeat(MAX_TEXT_LENGTH + 1);
    expect(enqueue(db, { fromSession: "A", toSession: "B", text: long })).toEqual({ ok: false, error: "text_too_long" });
    const exact = ok({ fromSession: "A", toSession: "B", text: "x".repeat(MAX_TEXT_LENGTH) });
    expect(exact.text.length).toBe(MAX_TEXT_LENGTH);
  });

  test("rate-limits after RATE_LIMIT messages in the window", () => {
    for (let i = 0; i < RATE_LIMIT; i++) {
      ok({ fromSession: "A", toSession: "B", text: `m${i}` });
    }
    expect(rateLimited(db, "A")).toBe(true);
    expect(enqueue(db, { fromSession: "A", toSession: "B", text: "one too many" })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    // A different sender is unaffected.
    expect(enqueue(db, { fromSession: "C", toSession: "B", text: "ok" }).ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* pull / read                                                         */
/* ------------------------------------------------------------------ */

describe("pull", () => {
  test("returns unread addressed to the session, oldest-first", () => {
    ok({ fromSession: "A", toSession: "B", text: "first" });
    ok({ fromSession: "A", toSession: "B", text: "second" });
    ok({ fromSession: "A", toSession: "C", text: "other recipient" });
    const pulled = pull(db, "B");
    expect(pulled.map((m) => m.text)).toEqual(["first", "second"]);
  });

  test("marks pulled messages read; a second pull is empty", () => {
    ok({ fromSession: "A", toSession: "B", text: "hello" });
    expect(pull(db, "B")).toHaveLength(1);
    expect(pull(db, "B")).toHaveLength(0);
    expect(unreadCount(db, "B")).toBe(0);
  });

  test("read is per recipient: pulling for B does not read C's messages", () => {
    ok({ fromSession: "A", toSession: "B", text: "for B" });
    ok({ fromSession: "A", toSession: "C", text: "for C" });
    pull(db, "B");
    expect(unreadCount(db, "B")).toBe(0);
    expect(unreadCount(db, "C")).toBe(1);
    expect(pull(db, "C").map((m) => m.text)).toEqual(["for C"]);
  });

  test("markRead is idempotent", () => {
    const m = ok({ fromSession: "A", toSession: "B", text: "hello" });
    markRead(db, m.id, "B");
    markRead(db, m.id, "B");
    expect(unreadCount(db, "B")).toBe(0);
    expect(pull(db, "B")).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* log / timeline                                                      */
/* ------------------------------------------------------------------ */

describe("log", () => {
  test("filters by session (sender or recipient), newest-first", () => {
    ok({ fromSession: "A", toSession: "B", text: "ab1" });
    ok({ fromSession: "B", toSession: "C", text: "bc" });
    ok({ fromSession: "A", toSession: "B", text: "ab2" });
    const forA = log(db, { sessionID: "A" });
    expect(forA.map((m) => m.text)).toEqual(["ab2", "ab1"]);
    const all = log(db, {});
    expect(all).toHaveLength(3);
  });

  test("respects the limit", () => {
    for (let i = 0; i < 5; i++) ok({ fromSession: "A", toSession: "B", text: `m${i}` });
    expect(log(db, { limit: 2 })).toHaveLength(2);
  });
});

describe("timeline", () => {
  test("oldest-first with the recipient's read flag", () => {
    const m1 = ok({ fromSession: "A", toSession: "B", text: "one" });
    ok({ fromSession: "B", toSession: "A", text: "two" });
    markRead(db, m1.id, "B");
    const rows = timeline(db, {});
    expect(rows.map((r) => r.text)).toEqual(["one", "two"]);
    expect(rows[0]!.read).toBe(true);
    expect(rows[1]!.read).toBe(false);
  });

  test("keeps the newest messages up to the limit", () => {
    for (let i = 0; i < 5; i++) ok({ fromSession: "A", toSession: "B", text: `m${i}` });
    const rows = timeline(db, { limit: 3 });
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.text)).toEqual(["m2", "m3", "m4"]);
  });
});

/* ------------------------------------------------------------------ */
/* Nicknames (creative identity)                                       */
/* ------------------------------------------------------------------ */

describe("nicknames", () => {
  test("the cap is a pinned product decision", () => {
    expect(MAX_NICKNAME_LENGTH).toBe(32);
  });

  test("set then read through the map", () => {
    expect(nicknameMap(db).size).toBe(0);
    setNickname(db, "A", "Falcão Veloz");
    expect(nicknameMap(db).get("A")).toBe("Falcão Veloz");
    expect(nicknameMap(db).size).toBe(1);
  });

  test("set replaces the previous nickname for the same session", () => {
    setNickname(db, "A", "first");
    setNickname(db, "A", "second");
    const map = nicknameMap(db);
    expect(map.size).toBe(1);
    expect(map.get("A")).toBe("second");
  });

  test("nicknames are independent per session", () => {
    setNickname(db, "A", "alpha-name");
    setNickname(db, "B", "beta-name");
    expect(nicknameMap(db).get("A")).toBe("alpha-name");
    expect(nicknameMap(db).get("B")).toBe("beta-name");
  });

  test("delete removes the nickname (idempotent); identity falls back", () => {
    setNickname(db, "A", "temporary");
    deleteNickname(db, "A");
    deleteNickname(db, "A");
    expect(nicknameMap(db).has("A")).toBe(false);
  });

  test("the schema is additive: an old database gains the nicknames table", async () => {
    // Simulate a database created before the nickname table existed (v1):
    // the full messages/message_reads schema, no nicknames — plus one row to
    // prove existing data survives the additive upgrade untouched.
    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(":memory:");
    raw.exec(`CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_session TEXT NOT NULL,
      to_session TEXT NOT NULL,
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent',
      no_reply INTEGER NOT NULL DEFAULT 0,
      reply_to INTEGER,
      created_at TEXT NOT NULL
    )`);
    raw.exec(`CREATE TABLE message_reads (
      message_id INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (message_id, session_id)
    )`);
    raw.exec(
      `INSERT INTO messages (from_session, to_session, text, created_at) VALUES ('A', 'B', 'legacy', '2026-01-01T00:00:00Z')`,
    );
    const oldDb: Db = {
      prepare: (sql: string) => {
        const st = raw.prepare(sql) as {
          get(...params: unknown[]): unknown
          all(...params: unknown[]): unknown[]
          run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
        };
        return {
          get: (...params: unknown[]) => st.get(...params),
          all: (...params: unknown[]) => st.all(...params),
          run: (...params: unknown[]) => {
            const r = st.run(...params);
            return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
          },
        };
      },
    };
    initSchema(oldDb);
    const cols = oldDb.prepare("PRAGMA table_info(nicknames)").all() as Array<{ name?: string }>;
    expect(cols.map((c) => c.name).sort()).toEqual(["name", "session_id", "updated_at"]);
    const version = oldDb.prepare("PRAGMA user_version").get() as { user_version?: number };
    expect(Number(version?.user_version ?? 0)).toBe(SCHEMA_VERSION);
    const legacy = oldDb.prepare("SELECT text FROM messages WHERE id = 1").get() as { text?: string };
    expect(legacy.text).toBe("legacy");
    raw.close();
  });
});