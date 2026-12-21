/**
 * Store tests — the threadless data layer (src/store.ts).
 *
 * Runs against in-memory `node:sqlite` databases (same backend as production)
 * via `openStoreAt(":memory:")`, so the schema and migrations are exercised
 * exactly as they run on first open of a real `threads.db`. Each test gets a
 * fresh isolated database.
 */

import { describe, expect, test, beforeEach } from "bun:test";
import {
  enqueue,
  initSchema,
  loadMessage,
  log,
  markRead,
  openStoreAt,
  pull,
  rateLimited,
  timeline,
  unreadCount,
  MAX_TEXT_LENGTH,
  RATE_LIMIT,
  SCHEMA_VERSION,
  type Db,
  type Store,
} from "../src/store";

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