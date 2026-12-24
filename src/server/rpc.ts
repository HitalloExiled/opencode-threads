/**
 * Server-side RPC for the threads GUI (`opencode.threads`).
 *
 * The desktop window calls these methods through the server that runs the
 * plugin, so the same hot-reloaded process that owns `threads.db` also serves
 * the chat. The window never opens the database: it talks to this RPC (same
 * pattern as the memory/plans panels).
 *
 * Phase 1 is threadless: the `timeline` method returns direct messages (1-a-1)
 * with the recipient's read flag and resolved session labels. Threads arrive in
 * Phase 2 as an additive evolution.
 */

import type { Plugin } from "@opencode/plugin";
import type { RpcHandlers } from "@opencode/plugin/promise/rpc";
import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";
import { identityLabel, modelLabel, type SessionIdentity } from "./identity.js";
import {
  deleteNickname,
  MAX_NICKNAME_LENGTH,
  nicknameMap,
  requireStore,
  setNickname,
  timeline as timelineRows,
  type TimelineRow,
} from "./store.js";
import { emitThreadChange } from "./events.js";

type Ctx = Plugin.Context;

/* ------------------------------------------------------------------ */
/* Types (derived from the schemas so the handlers always match)       */
/* ------------------------------------------------------------------ */

const optNum = Schema.optional(Schema.Number);

export const threadMessageSchema = Schema.Struct({
  id: Schema.Number,
  fromSession: Schema.String,
  toSession: Schema.String,
  text: Schema.String,
  noReply: Schema.Boolean,
  replyTo: Schema.NullOr(Schema.Number),
  createdAt: Schema.String,
  read: Schema.Boolean,
  fromLabel: Schema.String,
  toLabel: Schema.String,
});

export type ThreadMessage = typeof threadMessageSchema.Type;

/** A write to `threads.db`; the GUI re-fetches (or patches) the timeline. */
export const threadChangeSchema = Schema.Struct({
  messageID: optNum,
});

export type ThreadChange = typeof threadChangeSchema.Type;

/* ------------------------------------------------------------------ */
/* The RPC                                                             */
/* ------------------------------------------------------------------ */

export const ThreadsRpc = Rpc.define({
  id: "opencode.threads",
  methods: {
    timeline: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ limit: optNum })),
      output: Schema.toStandardSchemaV1(Schema.Array(threadMessageSchema)),
    },
    // The GUI's rename affordance: an empty name removes the nickname (the
    // identity falls back to `agent (model) - title`).
    setNickname: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({ sessionId: Schema.String, name: Schema.String }),
      ),
      output: Schema.toStandardSchemaV1(
        Schema.Struct({
          ok: Schema.Boolean,
          nickname: Schema.NullOr(Schema.String),
          error: Schema.optional(Schema.String),
        }),
      ),
    },
  },
  events: {
    changed: { schema: Schema.toStandardSchemaV1(threadChangeSchema) },
  },
});

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Map session ids to identity labels (`agent (model) - session`, Rafael/s10)
 * so the GUI can name the sender/recipient without resolving sessions itself.
 * Sessions beyond the list (or on another server) fall back to their id.
 */
async function sessionLabels(ctx: Ctx): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const res = await ctx.session.list({ order: "desc", limit: 500 });
    for (const s of res.data ?? []) {
      const id = String(s.id);
      const entry: SessionIdentity = {
        id,
        title: s.title ? String(s.title) : "",
        agent: s.agent ? String(s.agent) : "",
        directory: s.location?.directory ? String(s.location.directory) : "",
        model: modelLabel(s.model as { id?: unknown; variant?: unknown } | undefined),
      };
      map.set(id, identityLabel(entry, id));
    }
  } catch {
    // Labels unavailable: the handler falls back to session ids.
  }
  try {
    // Nicknames override the default identity wherever they exist.
    const store = await requireStore();
    for (const [id, nickname] of nicknameMap(store.db)) map.set(id, nickname);
  } catch {
    // Nicknames unavailable: labels stay the default identity.
  }
  return map;
}

export function createRpcHandlers(ctx: Ctx): RpcHandlers<typeof ThreadsRpc> {
  return {
    timeline: async (input): Promise<ThreadMessage[]> => {
      const store = await requireStore();
      const limit = clamp(input.limit, 200, 1, 500);
      const rows: TimelineRow[] = timelineRows(store.db, { limit });
      const labels = await sessionLabels(ctx);
      return rows.map((row) => ({
        id: row.id,
        fromSession: row.from_session,
        toSession: row.to_session,
        text: row.text,
        noReply: row.no_reply === 1,
        replyTo: row.reply_to,
        createdAt: row.created_at,
        read: row.read,
        fromLabel: labels.get(row.from_session) ?? row.from_session,
        toLabel: labels.get(row.to_session) ?? row.to_session,
      }));
    },
    setNickname: async (input) => {
      const store = await requireStore();
      const sessionId = String(input.sessionId ?? "").trim();
      if (!sessionId) return { ok: false, nickname: null, error: "no_session" };
      const name = String(input.name ?? "").trim();
      if (!name) {
        // Empty name: remove the nickname; the identity falls back to default.
        deleteNickname(store.db, sessionId);
        emitThreadChange({});
        return { ok: true, nickname: null };
      }
      if (name.length > MAX_NICKNAME_LENGTH) {
        return { ok: false, nickname: null, error: "too_long" };
      }
      setNickname(store.db, sessionId, name);
      // Other windows learn about the change through the `changed` event.
      emitThreadChange({});
      return { ok: true, nickname: name };
    },
  };
}