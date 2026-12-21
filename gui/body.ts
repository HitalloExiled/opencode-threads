/**
 * Threads chat body (Psychoscript): the global direct-message timeline.
 *
 * Reactivity model (same as the memory/plans panels): mutable state lives in
 * closures; the `sig` signal fires to redraw; render is synchronous and builds
 * the nodes from that state. Async work (the RPC `timeline`) runs in handlers
 * and fires the signal when it lands. The window never opens threads.db — it
 * calls the server's `opencode.threads` RPC (gui/rpc.ts).
 *
 * Phase 1 is threadless: a flat chronological timeline of 1-a-1 messages, each
 * a bubble with per-session colour/title, direction, timestamp, full text with
 * a "show more" for long ones, a replyTo citation, and read/unread/noReply
 * chips. No topics, groups or threads.
 */

// See gui/rpc.ts: the desktop GUI loader rejects `export =`; the IIFE keeps
// top-level names file-local for tsc and `module.exports` for the host.
(function () {
const ui = require("@opencode/ui");

/** Per-session identity colours (the app's avatar palette, hashed by session id). */
const AVATAR_COLORS: Color[] = [
  "avatar-orange",
  "avatar-yellow",
  "avatar-cyan",
  "avatar-green",
  "avatar-red",
  "avatar-pink",
  "avatar-blue",
  "avatar-purple",
];

/** Text length past which a bubble collapses behind a "show more". */
const COLLAPSE_AT = 280;
/** How much of a cited message the citation block quotes. */
const CITATION_LIMIT = 120;

function sessionColor(id: string): Color {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length] ?? "accent";
}

function errMessage(e: unknown): string {
  if (e && typeof e === "object") {
    const message = (e as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return String(e);
}

interface ChatBodyDeps {
  ctx: WindowContext;
  api: ThreadsRpcClient;
  T: TFunc;
}

function createChatBody(deps: ChatBodyDeps) {
  const { ctx, api, T } = deps;
  const I18n = ctx.services.I18n;
  const sig = ctx.CreateSignal();

  let messages: ThreadMessage[] = [];
  let loading = false;
  let error = "";
  /** Message ids whose text is expanded past the collapse point. */
  const expanded = new Set<number>();

  /** Friendly timestamp: relative inside a week, absolute date otherwise. */
  function timeLabel(createdAt: string): string {
    const ms = Date.parse(createdAt);
    if (!Number.isFinite(ms)) return createdAt;
    const diff = Date.now() - ms;
    if (diff < 60000) return T("time.now");
    const min = Math.floor(diff / 60000);
    if (min < 60) return I18n.RelativeTime(-min, "minute");
    const hr = Math.floor(min / 60);
    if (hr < 24) return I18n.RelativeTime(-hr, "hour");
    const day = Math.floor(hr / 24);
    if (day < 7) return I18n.RelativeTime(-day, "day");
    return I18n.Date(ms, "monthDayYear");
  }

  async function load(): Promise<void> {
    loading = true;
    error = "";
    sig.Fire();
    try {
      const rows = await api.timeline({ limit: 200 });
      messages = Array.isArray(rows) ? rows : [];
    } catch (e) {
      error = errMessage(e);
    } finally {
      loading = false;
      sig.Fire();
    }
  }

  function toggleExpand(id: number): void {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
    sig.Fire();
  }

  function headerNode(view: View): UiNode {
    const count = messages.length;
    return ui.col({ w: "full", gap: 2 }, [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.icon("message-circle", { size: 16, color: "text-weak" }),
        ui.text(T("chat.title"), { size: 15, weight: "semibold", color: "text-strong" }),
        count > 0 ? ui.text(T("messageCount", { count }), { size: 12, color: "text-faint" }) : null,
        ui.box({ grow: 1 }),
        ui.iconButton({
          key: "threads-refresh",
          icon: "outline-rotate-clockwise",
          label: T("refresh"),
          variant: "ghost-muted",
          size: "small",
          onPress: view.Handler(() => void load()),
        }),
      ]),
      ui.text(T("chat.subtitle"), { size: 12, color: "text-weak" }),
    ]);
  }

  function emptyNode(): UiNode {
    return ui.col({ w: "full", grow: 1, gap: 4, align: "center", justify: "center" }, [
      ui.icon("message-circle", { size: 24, color: "icon-weaker" }),
      ui.text(T("empty.title"), { size: 14, weight: "medium", color: "text-strong", textAlign: "center" }),
      ui.text(T("empty.hint"), { size: 12, color: "text-weak", textAlign: "center" }),
    ]);
  }

  /** The replyTo citation: who it answers and a bounded quote of that message. */
  function citationNode(msg: ThreadMessage, byId: Map<number, ThreadMessage>): UiNode {
    const ref = msg.replyTo != null ? byId.get(msg.replyTo) : undefined;
    const head = ref ? `${T("replyTo")} ${ref.fromLabel}` : T("replyTo");
    const quote = ref
      ? ref.text.slice(0, CITATION_LIMIT) + (ref.text.length > CITATION_LIMIT ? "…" : "")
      : T("replyNotFound");
    return ui.col({ w: "full", gap: 2, pad: 6, radius: 6, fill: "surface-2" }, [
      ui.row({ w: "full", gap: 4, align: "center" }, [
        ui.icon("corner-down-right", { size: 11, color: "text-weaker" }),
        ui.text(head, { size: 11, color: "text-weak" }),
      ]),
      ui.text(quote, { size: 11, color: "text-weak", wrap: true }),
    ]);
  }

  /** One direct message as a bubble. */
  function bubbleNode(view: View, msg: ThreadMessage, byId: Map<number, ThreadMessage>): UiNode {
    const fromColor = sessionColor(msg.fromSession);
    const toColor = sessionColor(msg.toSession);
    const isExpanded = expanded.has(msg.id);
    const longText = msg.text.length > COLLAPSE_AT;
    const shownText = longText && !isExpanded ? msg.text.slice(0, COLLAPSE_AT) + "…" : msg.text;

    const children: (UiNode | null)[] = [];

    // Header: sender → recipient (per-session colour dots), timestamp, read chip.
    children.push(
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.box({ w: 8, h: 8, radius: 4, fill: fromColor }),
        ui.text(msg.fromLabel, { size: 12, weight: "semibold", color: "text-strong" }),
        ui.icon("arrow-right", { size: 12, color: "text-weaker" }),
        ui.box({ w: 8, h: 8, radius: 4, fill: toColor }),
        ui.text(msg.toLabel, { size: 12, weight: "medium", color: "text-base" }),
        ui.box({ grow: 1 }),
        ui.text(timeLabel(msg.createdAt), { size: 11, color: "text-weaker" }),
        ui.pill({ text: T(msg.read ? "chip.read" : "chip.unread"), tone: msg.read ? "success" : "warning" }),
      ]),
    );

    // Body: the full text, collapsed behind "show more" when long.
    const bodyChildren: (UiNode | null)[] = [
      ui.text(shownText, { size: 13, color: "text-base", wrap: true }),
    ];
    if (longText) {
      bodyChildren.push(
        ui.button({
          key: `threads-expand-${msg.id}`,
          text: T(isExpanded ? "showLess" : "showMore"),
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => toggleExpand(msg.id)),
        }),
      );
    }
    children.push(ui.col({ w: "full", gap: 4 }, bodyChildren));

    // Footer: noReply chip and the replyTo citation, when present.
    const footerChildren: (UiNode | null)[] = [];
    if (msg.noReply) {
      footerChildren.push(ui.pill({ text: T("chip.noReply"), tone: "accent" }));
    }
    if (msg.replyTo != null) {
      footerChildren.push(citationNode(msg, byId));
    }
    if (footerChildren.length > 0) {
      children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, footerChildren));
    }

    return ui.col({ key: `threads-msg-${msg.id}`, w: "full", gap: 6, pad: 10, radius: 8, fill: "surface-1" }, children);
  }

  function render(view: View): UiNode {
    if (loading && messages.length === 0) {
      return ui.col({ w: "full", h: "full", fill: "bg-base", pad: 12 }, [
        ui.row({ w: "full", grow: 1, gap: 8, align: "center", justify: "center" }, [
          ui.loader({ size: 16 }),
          ui.text(T("loading"), { size: 13, color: "text-weak" }),
        ]),
      ]);
    }
    if (error !== "") {
      return ui.col({ w: "full", h: "full", fill: "bg-base", pad: 12, gap: 8 }, [
        ui.text(`${T("loadError")}: ${error}`, { size: 13, color: "status-danger", wrap: true }),
        ui.button({
          key: "threads-retry",
          text: T("refresh"),
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => void load()),
        }),
      ]);
    }

    const byId = new Map<number, ThreadMessage>();
    for (const m of messages) byId.set(m.id, m);

    const listChildren: (UiNode | null)[] = [];
    if (messages.length === 0) {
      listChildren.push(emptyNode());
    } else {
      listChildren.push(
        ui.virtualList({
          key: "threads-chat",
          w: "full",
          grow: 1,
          count: messages.length,
          estimatedRowHeight: 96,
          gap: 8,
          version: sig.Version(),
          rowKey: (i) => `threads:${messages[i]!.id}`,
          renderRow: (i) => bubbleNode(view, messages[i]!, byId),
        }),
      );
    }

    return ui.col({ w: "full", h: "full", fill: "bg-base", pad: 12 }, [
      headerNode(view),
      ui.col({ w: "full", grow: 1, gap: 8 }, listChildren),
    ]);
  }

  return { render, load };
}

module.exports = { createChatBody };
})();