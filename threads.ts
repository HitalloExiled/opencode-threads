/**
 * threads — tool definitions (registration lives in ./index.ts under the
 * "threads" namespace).
 *
 * In Code Mode these are callable as tools.threads.send / tools.threads.sessions
 * / tools.threads.inbox / tools.threads.log; in regular sessions the effective
 * names are threads_send, threads_sessions, ... (`options.namespace` prefixes
 * them).
 *
 * The tools talk to `threads.db` directly through `./src/server/store.ts` (the same
 * data layer as the GUI). Phase 1 is threadless: point-to-point messages, no
 * threads, no topics, no groups. `replyTo` is a pure citation.
 *
 * Every send wakes the recipient (`ctx.session.synthetic({ resume: true })`,
 * falling back to a queued prompt) so it pulls the message immediately; the
 * inbox pull is the source of truth, so a burst of sends coalesces into one
 * pull (extra wakes are harmless).
 */

import { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { z } from "zod";
import {
  enqueue,
  loadMessage,
  log as logRows,
  MAX_NICKNAME_LENGTH,
  MAX_TEXT_LENGTH,
  nicknameMap,
  pull,
  requireStore,
  setNickname,
  type MessageRow,
  type StoreError,
} from "./src/server/store.js";
import { emitThreadChange } from "./src/server/events.js";
import { identityLabel, modelLabel, type SessionIdentity } from "./src/server/identity.js";
import { notificationLocale, tn, type NotificationLocale } from "./src/server/notifications.js";

type ToolResult = { content: string; metadata?: Record<string, unknown> };
type Ctx = Plugin.Context;

/** Catalog group label. Code Mode truncates this at ~119 characters. */
export const THREADS_NAMESPACE = {
  name: "threads",
  description:
    "Direct messages between agent sessions: send, list sessions, pull inbox, history.",
} as const;

function fail(error: string): ToolResult {
  return { content: `❌ ${error}`, metadata: { rejected: true } };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The interface locale from plugin storage; unknown falls back to EN-US. */
async function locale(ctx: Ctx): Promise<NotificationLocale> {
  try {
    return notificationLocale((await ctx.storage.get("locale")) as string | null | undefined);
  } catch {
    return "en-us";
  }
}

/** Map a store error code to its localized message. */
function storeErrorText(loc: NotificationLocale, error: StoreError): string {
  if (error === "rate_limited") return tn(loc, "error.rate_limited");
  if (error === "empty_text") return tn(loc, "error.empty_text");
  return tn(loc, "error.text_too_long", MAX_TEXT_LENGTH);
}

/* ------------------------------------------------------------------ */
/* Session helpers                                                      */
/* ------------------------------------------------------------------ */

type SessionEntry = SessionIdentity;

/** List sessions (newest first) as plain entries for the agent. */
async function listSessions(ctx: Ctx, limit: number): Promise<SessionEntry[]> {
  try {
    const res = await ctx.session.list({ order: "desc", limit });
    return (res.data ?? []).map((s) => ({
      id: String(s.id),
      title: s.title ? String(s.title) : "",
      agent: s.agent ? String(s.agent) : "",
      directory: s.location?.directory ? String(s.location.directory) : "",
      model: modelLabel(s.model as { id?: unknown; variant?: unknown } | undefined),
    }));
  } catch {
    return [];
  }
}

/**
 * A short human label for a session: the nickname when set (creative identity),
 * otherwise `agent (model) - session`, with fallbacks.
 */
function sessionLabel(sessions: SessionEntry[], id: string, nicknames: Map<string, string>): string {
  return nicknames.get(id) ?? identityLabel(sessions.find((s) => s.id === id), id);
}

/** Verify a session exists; returns true when `sessionID` resolves. */
async function sessionExists(ctx: Ctx, sessionID: string): Promise<boolean> {
  try {
    await ctx.session.get({ sessionID: sessionID as never });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wake the recipient so it pulls the message now. Synthetic notice first
 * (immediate resume), queued prompt as the fallback. Best-effort: a failed wake
 * never fails the send, because the inbox pull is the source of truth.
 */
async function wakeRecipient(
  ctx: Ctx,
  sessionID: string,
  notice: string,
): Promise<void> {
  try {
    await ctx.session.synthetic({ sessionID: sessionID as never, text: notice, resume: true });
    return;
  } catch {
    /* fall through to the queued prompt */
  }
  try {
    await ctx.session.prompt({
      sessionID: sessionID as never,
      text: notice,
      delivery: "queue",
    });
  } catch {
    /* best effort: the recipient still sees the message on its next inbox pull */
  }
}

/* ------------------------------------------------------------------ */
/* send                                                                 */
/* ------------------------------------------------------------------ */

const sendInput = z.object({
  to: z.string().min(1).describe("Recipient session id."),
  text: z.string().describe("Message body to send."),
  noReply: z.boolean().optional().describe("Skip expecting a reply."),
  replyTo: z.number().int().positive().optional().describe("Message id cited."),
});

export function sendTool(ctx: Ctx) {
  return {
    name: "send",
    description: "Send a direct message to a session by id; it is woken to read and reply.",
    input: sendInput,
    async execute(input: z.infer<typeof sendInput>, toolCtx: ToolContext): Promise<ToolResult> {
      const loc = await locale(ctx);
      const from = String(toolCtx.sessionID);
      const to = input.to.trim();

      if (!to) return fail(tn(loc, "error.empty_text"));
      if (to === from) return fail(tn(loc, "error.self_send"));
      if (!(await sessionExists(ctx, to))) {
        return fail(tn(loc, "error.session_not_found", to));
      }

      try {
        const store = await requireStore();
        if (input.replyTo != null && !loadMessage(store.db, input.replyTo)) {
          return fail(tn(loc, "error.reply_not_found", input.replyTo));
        }

        const result = enqueue(store.db, {
          fromSession: from,
          toSession: to,
          text: input.text,
          noReply: input.noReply,
          replyTo: input.replyTo,
        });
        if (!result.ok) return fail(storeErrorText(loc, result.error));

        // Wake the recipient with a localized notice naming the sender.
        const sessions = await listSessions(ctx, 100);
        const fromLabel = sessionLabel(sessions, from, nicknameMap(store.db));
        const notice = result.message.no_reply
          ? tn(loc, "notice.noreply", fromLabel)
          : tn(loc, "notice.reply", fromLabel);
        await wakeRecipient(ctx, to, notice);

        // The GUI chat learns about the new message through the `changed` event.
        emitThreadChange({ messageID: result.message.id });

        return {
          content: tn(loc, "send.sent", to, result.message.id),
          metadata: { messageId: result.message.id, to },
        };
      } catch (error) {
        return fail(tn(loc, "error.store", errorText(error)));
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* sessions                                                             */
/* ------------------------------------------------------------------ */

const sessionsInput = z.object({
  limit: z.number().int().positive().optional().describe("Max sessions to list."),
});

export function sessionsTool(ctx: Ctx) {
  return {
    name: "sessions",
    description: "List sessions (id, agent, project, title) to pick a message recipient.",
    input: sessionsInput,
    async execute(input: z.infer<typeof sessionsInput>, toolCtx: ToolContext): Promise<ToolResult> {
      const loc = await locale(ctx);
      const current = String(toolCtx.sessionID);
      const limit = input.limit ?? 50;
      const sessions = await listSessions(ctx, limit);

      if (sessions.length === 0) {
        return { content: tn(loc, "sessions.none"), metadata: { count: 0 } };
      }

      let nicknames = new Map<string, string>();
      try {
        nicknames = nicknameMap((await requireStore()).db);
      } catch {
        /* No store: rows render without the nickname tag. */
      }

      const lines = sessions.map((s) => {
        const project = s.directory.split("/").pop() || s.directory || "?";
        const currentTag = s.id === current ? ` ${tn(loc, "sessions.current")}` : "";
        const title = s.title ? ` · ${s.title}` : "";
        const agent = s.agent ? ` · ${s.agent}${s.model ? ` (${s.model})` : ""}` : "";
        const nickname = nicknames.get(s.id);
        const nicknameTag = nickname ? ` · ${nickname}` : "";
        return `- ${s.id}${nicknameTag} · ${project}${agent}${title}${currentTag}`;
      });

      return {
        content: [tn(loc, "sessions.header"), ...lines].join("\n"),
        metadata: { count: sessions.length, current },
      };
    },
  };
}

/* ------------------------------------------------------------------ */
/* inbox                                                                */
/* ------------------------------------------------------------------ */

/**
 * Sender segment for rendered lines: the human label, with the session id in
 * parentheses when it differs, so the agent can reply with threads.send without
 * a separate threads.sessions lookup. When the label already is the id (no
 * title/agent), the id is shown once.
 */
function withSenderId(label: (id: string) => string, id: string): string {
  const name = label(id);
  return name === id ? name : `${name} (${id})`;
}

/** Render one message as a readable block (header line + body). */
function renderMessage(loc: NotificationLocale, m: MessageRow, label: (id: string) => string): string {
  const tags: string[] = [];
  if (m.reply_to != null) tags.push(tn(loc, "msg.replyTo", m.reply_to));
  if (m.no_reply) tags.push(tn(loc, "msg.noReply"));
  const tagLine = tags.length > 0 ? ` ${tags.join(" ")}` : "";
  return `#${m.id} · ${withSenderId(label, m.from_session)}${tagLine}\n${m.text}`;
}

const inboxInput = z.object({});

export function inboxTool(ctx: Ctx) {
  return {
    name: "inbox",
    description: "Pull your unread messages (marks them read); reply with threads.send.",
    input: inboxInput,
    async execute(_input: z.infer<typeof inboxInput>, toolCtx: ToolContext): Promise<ToolResult> {
      const loc = await locale(ctx);
      const sessionID = String(toolCtx.sessionID);
      try {
        const store = await requireStore();
        const messages = pull(store.db, sessionID);
        if (messages.length === 0) {
          return { content: tn(loc, "inbox.none"), metadata: { count: 0 } };
        }
        // The recipient read the messages: the GUI's read flags follow.
        emitThreadChange({});
        const sessions = await listSessions(ctx, 100);
        const nicknames = nicknameMap(store.db);
        const label = (id: string) => sessionLabel(sessions, id, nicknames);
        const lines = messages.map((m) => renderMessage(loc, m, label));
        return {
          content: [tn(loc, "inbox.header", messages.length), ...lines].join("\n"),
          metadata: {
            count: messages.length,
            messages: messages.map((m) => ({
              id: m.id,
              from: m.from_session,
              text: m.text,
              noReply: m.no_reply === 1,
              replyTo: m.reply_to,
              createdAt: m.created_at,
            })),
          },
        };
      } catch (error) {
        return fail(tn(loc, "error.store", errorText(error)));
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* log                                                                  */
/* ------------------------------------------------------------------ */

const logInput = z.object({
  session: z.string().optional().describe("Only this session's messages."),
  limit: z.number().int().positive().optional().describe("Max messages to show."),
});

export function logTool(ctx: Ctx) {
  return {
    name: "log",
    description: "Recent message history involving a session (yours by default).",
    input: logInput,
    async execute(input: z.infer<typeof logInput>, toolCtx: ToolContext): Promise<ToolResult> {
      const loc = await locale(ctx);
      const sessionID = input.session?.trim() || String(toolCtx.sessionID);
      const limit = input.limit ?? 50;
      try {
        const store = await requireStore();
        const rows = logRows(store.db, { sessionID, limit });
        if (rows.length === 0) {
          return { content: tn(loc, "log.none"), metadata: { count: 0 } };
        }
        const sessions = await listSessions(ctx, 100);
        const nicknames = nicknameMap(store.db);
        const label = (id: string) => sessionLabel(sessions, id, nicknames);
        // Newest-first is the store order; render oldest-first for chat reading.
        const lines = [...rows].reverse().map((m) => {
          const tags: string[] = [];
          if (m.reply_to != null) tags.push(tn(loc, "msg.replyTo", m.reply_to));
          if (m.no_reply) tags.push(tn(loc, "msg.noReply"));
          const tagLine = tags.length > 0 ? ` ${tags.join(" ")}` : "";
          return `#${m.id} · ${withSenderId(label, m.from_session)} → ${label(m.to_session)}${tagLine} · ${m.created_at}\n${m.text}`;
        });
        return {
          content: [tn(loc, "log.header", limit), ...lines].join("\n"),
          metadata: { count: rows.length, session: sessionID },
        };
      } catch (error) {
        return fail(tn(loc, "error.store", errorText(error)));
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* rename (nickname)                                                   */
/* ------------------------------------------------------------------ */

const renameInput = z.object({
  name: z.string().describe("New nickname for this session."),
});

/**
 * Gives the CALLING session a creative nickname (self-only: there is no target
 * parameter — agents name themselves). The nickname is tied to the session id
 * and replaces the default `agent (model) - title` identity everywhere in
 * threads; the GUI can remove it (empty prompt) and rename any session.
 */
export function renameTool(ctx: Ctx) {
  return {
    name: "rename",
    description: "Give this session a nickname; it replaces the default identity everywhere.",
    input: renameInput,
    async execute(input: z.infer<typeof renameInput>, toolCtx: ToolContext): Promise<ToolResult> {
      const loc = await locale(ctx);
      const sessionID = String(toolCtx.sessionID);
      const name = input.name.trim();

      if (!name) return fail(tn(loc, "error.empty_nickname"));
      if (name.length > MAX_NICKNAME_LENGTH) {
        return fail(tn(loc, "error.nickname_too_long", MAX_NICKNAME_LENGTH));
      }

      try {
        const store = await requireStore();
        setNickname(store.db, sessionID, name);
        // The GUI chat repaints through the `changed` event.
        emitThreadChange({});
        return {
          content: tn(loc, "rename.done", name),
          metadata: { nickname: name },
        };
      } catch (error) {
        return fail(tn(loc, "error.store", errorText(error)));
      }
    },
  };
}