/**
 * Tool-path tests for the threads tools (threads.ts).
 *
 * These drive the REAL `send/sessions/inbox/log` execute functions against a
 * throwaway `threads.db` (the tools' `requireStore()` honours `process.env
 * .THREADS_DB`, created lazily on first call) and a fake host context, so the
 * whole path — guards, store, wake, read flags — is exercised without touching
 * the live DB or a real session.
 */

import { describe, expect, test, beforeAll, afterAll, beforeEach } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";

// Throwaway DB. Must be set before the first `requireStore()` call in this
// process; the store memoizes its connection, so the env is set at module load.
const dbPath = join(tmpdir(), `threads-tool-${randomUUID()}.db`);
process.env.THREADS_DB = dbPath;

import { inboxTool, logTool, renameTool, sendTool, sessionsTool } from "../threads";
import { onThreadChange } from "../src/server/events";
import { requireStore, type Db } from "../src/server/store";

let db: Db;

beforeAll(async () => {
  db = (await requireStore()).db;
});

beforeEach(() => {
  // Isolate each test: clear the tables so rate windows and read flags never
  // leak between tests. (AUTOINCREMENT ids keep growing; that is fine.)
  db.prepare("DELETE FROM messages").run();
  db.prepare("DELETE FROM message_reads").run();
  db.prepare("DELETE FROM nicknames").run();
});

afterAll(() => {
  try {
    rmSync(dbPath, { force: true });
  } catch {
    /* ignore */
  }
});

/* ------------------------------------------------------------------ */
/* Fake host context                                                   */
/* ------------------------------------------------------------------ */

type SessionSeed = { id: string; title?: string; agent?: string; directory?: string };
type Wake = { sessionID: string; text: string; resume?: boolean; delivery?: string; via: "synthetic" | "prompt" };

function makeCtx(opts?: {
  locale?: string;
  sessions?: SessionSeed[];
  syntheticFails?: boolean;
  promptFails?: boolean;
}) {
  const sessions = opts?.sessions ?? [];
  const wakes: Wake[] = [];
  const ctx = {
    storage: {
      get: async (key: string) => (key === "locale" ? opts?.locale ?? "en-us" : undefined),
    },
    session: {
      list: async () => ({
        data: sessions.map((s) => ({
          id: s.id,
          title: s.title ?? "",
          agent: s.agent ?? "",
          location: s.directory ? { directory: s.directory } : undefined,
        })),
      }),
      get: async ({ sessionID }: { sessionID: string }) => {
        const found = sessions.find((s) => s.id === sessionID);
        if (!found) throw new Error(`session ${sessionID} not found`);
        return found;
      },
      synthetic: async ({ sessionID, text, resume }: { sessionID: string; text: string; resume?: boolean }) => {
        if (opts?.syntheticFails) throw new Error("synthetic unavailable");
        wakes.push({ sessionID, text, resume, via: "synthetic" });
      },
      prompt: async ({ sessionID, text, delivery }: { sessionID: string; text: string; delivery?: string }) => {
        if (opts?.promptFails) throw new Error("prompt unavailable");
        wakes.push({ sessionID, text, delivery, via: "prompt" });
      },
    },
  };
  return { ctx: ctx as never, wakes };
}

const toolCtx = (sessionID: string) => ({ sessionID }) as never;

function rejected(result: { metadata?: Record<string, unknown> }): boolean {
  return result.metadata?.rejected === true;
}

/* ------------------------------------------------------------------ */
/* send                                                                */
/* ------------------------------------------------------------------ */

describe("threads.send", () => {
  test("delivers a message, wakes the recipient, marks it unread for them", async () => {
    const { ctx, wakes } = makeCtx({
      sessions: [
        { id: "A", title: "Alpha", directory: "/proj/alpha" },
        { id: "B", title: "Beta", directory: "/proj/beta" },
      ],
    });
    const res = await sendTool(ctx).execute({ to: "B", text: "hello B" }, toolCtx("A"));
    expect(rejected(res)).toBe(false);
    expect(typeof res.metadata?.messageId).toBe("number");

    // The recipient was woken synthetically with resume.
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.via).toBe("synthetic");
    expect(wakes[0]!.sessionID).toBe("B");
    expect(wakes[0]!.resume).toBe(true);
    expect(wakes[0]!.text).toContain("Alpha");

    // It is unread for B until B pulls it.
    const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(res.metadata!.messageId as number);
    expect(row).not.toBeUndefined();
    expect((row as { to_session: string }).to_session).toBe("B");
  });

  test("rejects a self-send", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A", title: "Alpha" }] });
    const res = await sendTool(ctx).execute({ to: "A", text: "me" }, toolCtx("A"));
    expect(rejected(res)).toBe(true);
    expect(res.content).toContain("yourself");
  });

  test("rejects an unknown recipient", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A", title: "Alpha" }] });
    const res = await sendTool(ctx).execute({ to: "ghost", text: "hi" }, toolCtx("A"));
    expect(rejected(res)).toBe(true);
    expect(res.content).toContain("ghost");
  });

  test("rejects empty text", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }, { id: "B" }] });
    const res = await sendTool(ctx).execute({ to: "B", text: "   " }, toolCtx("A"));
    expect(rejected(res)).toBe(true);
  });

  test("persists noReply and cites replyTo", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }, { id: "B" }] });
    const first = await sendTool(ctx).execute({ to: "B", text: "base" }, toolCtx("A"));
    const second = await sendTool(ctx).execute(
      { to: "A", text: "reply", noReply: true, replyTo: first.metadata!.messageId as number },
      toolCtx("B"),
    );
    expect(rejected(second)).toBe(false);
    const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(second.metadata!.messageId as number) as {
      no_reply: number;
      reply_to: number | null;
    };
    expect(row.no_reply).toBe(1);
    expect(row.reply_to).toBe(first.metadata!.messageId as number);
  });

  test("rejects a replyTo that does not resolve", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }, { id: "B" }] });
    const res = await sendTool(ctx).execute({ to: "B", text: "x", replyTo: 9999 }, toolCtx("A"));
    expect(rejected(res)).toBe(true);
  });

  test("rate-limits past the cap", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }, { id: "B" }] });
    for (let i = 0; i < 30; i++) {
      const res = await sendTool(ctx).execute({ to: "B", text: `m${i}` }, toolCtx("A"));
      expect(rejected(res)).toBe(false);
    }
    const overflow = await sendTool(ctx).execute({ to: "B", text: "one too many" }, toolCtx("A"));
    expect(rejected(overflow)).toBe(true);
    expect(overflow.content).toContain("Rate limit");
  });

  test("falls back to a queued prompt when synthetic fails", async () => {
    const { ctx, wakes } = makeCtx({
      sessions: [{ id: "A" }, { id: "B" }],
      syntheticFails: true,
    });
    const res = await sendTool(ctx).execute({ to: "B", text: "hi" }, toolCtx("A"));
    expect(rejected(res)).toBe(false);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.via).toBe("prompt");
    expect(wakes[0]!.delivery).toBe("queue");
  });

  test("emits a change for the GUI", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }, { id: "B" }] });
    let received: unknown = null;
    const off = onThreadChange((change) => {
      received = change;
    });
    try {
      await sendTool(ctx).execute({ to: "B", text: "ping" }, toolCtx("A"));
    } finally {
      off();
    }
    expect(received).not.toBeNull();
    expect(typeof (received as { messageID?: number }).messageID).toBe("number");
  });
});

/* ------------------------------------------------------------------ */
/* sessions                                                            */
/* ------------------------------------------------------------------ */

describe("threads.sessions", () => {
  test("lists sessions and tags the current one", async () => {
    const { ctx } = makeCtx({
      sessions: [
        { id: "A", title: "Alpha", agent: "build", directory: "/proj/alpha" },
        { id: "B", title: "Beta", agent: "executor", directory: "/proj/beta" },
      ],
    });
    const res = await sessionsTool(ctx).execute({}, toolCtx("A"));
    expect(res.metadata?.count).toBe(2);
    expect(res.content).toContain("A");
    expect(res.content).toContain("B");
    expect(res.content).toContain("(current)");
    expect(res.content).toContain("Alpha");
  });

  test("reports when there are no sessions", async () => {
    const { ctx } = makeCtx({ sessions: [] });
    const res = await sessionsTool(ctx).execute({}, toolCtx("A"));
    expect(res.metadata?.count).toBe(0);
    expect(res.content).toBe("No sessions found.");
  });
});

/* ------------------------------------------------------------------ */
/* inbox                                                               */
/* ------------------------------------------------------------------ */

describe("threads.inbox", () => {
  test("pulls unread addressed to the caller and marks them read", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }, { id: "B", title: "Beta" }] });
    await sendTool(ctx).execute({ to: "B", text: "for B" }, toolCtx("A"));
    await sendTool(ctx).execute({ to: "B", text: "second for B" }, toolCtx("A"));
    await sendTool(ctx).execute({ to: "A", text: "for A" }, toolCtx("B"));

    const res = await inboxTool(ctx).execute({}, toolCtx("B"));
    expect(res.metadata?.count).toBe(2);
    expect(res.content).toContain("for B");
    expect(res.content).toContain("second for B");
    expect(res.content).not.toContain("for A");

    // Pulled => read; a second inbox is empty.
    const again = await inboxTool(ctx).execute({}, toolCtx("B"));
    expect(again.metadata?.count).toBe(0);
    expect(again.content).toBe("No unread messages.");
  });

  test("renders noReply and reply markers", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }, { id: "B" }] });
    const first = await sendTool(ctx).execute({ to: "B", text: "base", noReply: true }, toolCtx("A"));
    await sendTool(ctx).execute({ to: "B", text: "reply", replyTo: first.metadata!.messageId as number }, toolCtx("A"));

    const res = await inboxTool(ctx).execute({}, toolCtx("B"));
    expect(res.content).toContain("[no reply]");
    expect(res.content).toContain("[reply #");
  });

  test("shows the sender's session id so the agent can reply directly", async () => {
    const { ctx } = makeCtx({
      sessions: [{ id: "ses_alpha", title: "Alpha" }, { id: "ses_beta", title: "Beta" }],
    });
    await sendTool(ctx).execute({ to: "ses_beta", text: "hi B" }, toolCtx("ses_alpha"));
    const res = await inboxTool(ctx).execute({}, toolCtx("ses_beta"));
    expect(res.content).toContain("ses_alpha");
  });

  test("shows the id once when the label already is the id (no title/agent)", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "ses_x" }, { id: "ses_y" }] });
    await sendTool(ctx).execute({ to: "ses_y", text: "hi" }, toolCtx("ses_x"));
    const res = await inboxTool(ctx).execute({}, toolCtx("ses_y"));
    expect(res.content).toContain("ses_x");
    expect(res.content).not.toContain("ses_x (ses_x)");
  });
});

/* ------------------------------------------------------------------ */
/* log                                                                 */
/* ------------------------------------------------------------------ */

describe("threads.log", () => {
  test("shows history involving the caller, oldest-first", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A", title: "Alpha" }, { id: "B", title: "Beta" }] });
    await sendTool(ctx).execute({ to: "B", text: "ab1" }, toolCtx("A"));
    await sendTool(ctx).execute({ to: "A", text: "ba1" }, toolCtx("B"));

    const res = await logTool(ctx).execute({}, toolCtx("A"));
    expect(res.metadata?.count).toBe(2);
    expect(res.content).toContain("ab1");
    expect(res.content).toContain("ba1");
  });

  test("shows the sender's session id in the history", async () => {
    const { ctx } = makeCtx({
      sessions: [{ id: "ses_alpha", title: "Alpha" }, { id: "ses_beta", title: "Beta" }],
    });
    await sendTool(ctx).execute({ to: "ses_beta", text: "ab" }, toolCtx("ses_alpha"));
    const res = await logTool(ctx).execute({}, toolCtx("ses_beta"));
    expect(res.content).toContain("ses_alpha");
  });

  test("reports when there is no history", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }] });
    const res = await logTool(ctx).execute({}, toolCtx("A"));
    expect(res.metadata?.count).toBe(0);
    expect(res.content).toBe("No messages yet.");
  });
});

/* ------------------------------------------------------------------ */
/* rename (nickname — self-only)                                       */
/* ------------------------------------------------------------------ */

describe("threads.rename", () => {
  test("names the calling session and persists the nickname", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A", title: "Alpha" }] });
    const res = await renameTool(ctx).execute({ name: "Falcão Veloz" }, toolCtx("A"));
    expect(rejected(res)).toBe(false);
    expect(res.metadata?.nickname).toBe("Falcão Veloz");
    expect(res.content).toContain("Falcão Veloz");
    const row = db.prepare("SELECT name FROM nicknames WHERE session_id = ?").get("A") as {
      name: string;
    };
    expect(row.name).toBe("Falcão Veloz");
  });

  test("trims the name and replaces the previous one", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }] });
    await renameTool(ctx).execute({ name: "  first  " }, toolCtx("A"));
    const res = await renameTool(ctx).execute({ name: "second" }, toolCtx("A"));
    expect(rejected(res)).toBe(false);
    const row = db.prepare("SELECT name FROM nicknames WHERE session_id = ?").get("A") as {
      name: string;
    };
    expect(row.name).toBe("second");
  });

  test("rejects an empty name (the tool cannot remove — that is the GUI's job)", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }] });
    const res = await renameTool(ctx).execute({ name: "   " }, toolCtx("A"));
    expect(rejected(res)).toBe(true);
    expect(res.content).toContain("empty");
  });

  test("rejects a name over the cap", async () => {
    const { ctx } = makeCtx({ sessions: [{ id: "A" }] });
    const res = await renameTool(ctx).execute({ name: "x".repeat(33) }, toolCtx("A"));
    expect(rejected(res)).toBe(true);
    expect(res.content).toContain("too long");
  });

  test("the nickname overrides the sender label in the wake notice", async () => {
    const { ctx, wakes } = makeCtx({
      sessions: [{ id: "A", title: "Alpha" }, { id: "B", title: "Beta" }],
    });
    await renameTool(ctx).execute({ name: "Falcão" }, toolCtx("A"));
    await sendTool(ctx).execute({ to: "B", text: "oi" }, toolCtx("A"));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.text).toContain("Falcão");
  });

  test("threads.sessions tags the nickname after the id", async () => {
    const { ctx } = makeCtx({
      sessions: [{ id: "A", title: "Alpha" }, { id: "B", title: "Beta" }],
    });
    await renameTool(ctx).execute({ name: "Falcão" }, toolCtx("A"));
    const res = await sessionsTool(ctx).execute({}, toolCtx("A"));
    expect(res.content).toContain("- A · Falcão");
  });
});