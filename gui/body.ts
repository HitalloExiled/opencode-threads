/**
 * Threads chat body (Psychoscript): the global direct-message chat.
 *
 * Wide windows get two columns: the conversation list — grouped by the
 * participant pair of the 1-a-1 messages (gui/groups.ts, pure) — separated
 * from the conversation by a native resizable divider (`ui.splitPane`:
 * pointer + Shift+Arrow, width persisted in the app Store). The conversation
 * column is capped at CONV_MAX_W and centered: the margin fix for wide
 * screens. Narrow windows collapse to a single column with a back button;
 * the body width comes from the pinned detection surface's events — the
 * contract does not expose layout width (opencode-rune.md § layout).
 *
 * Multiselect filters (participants, projects) narrow the list: OR inside a
 * filter, AND between them. Clicking a group opens its conversation.
 *
 * Reactivity model (same as the memory/plans panels): mutable state lives in
 * closures; the `sig` signal fires to redraw; render is synchronous. Async
 * work (the RPC `timeline`) runs in handlers and fires the signal when it
 * lands. The window never opens threads.db — it calls the server's
 * `opencode.threads` RPC (gui/rpc.ts).
 */

// See gui/rpc.ts: the desktop GUI loader rejects `export =`; the IIFE keeps
// top-level names file-local for tsc and `module.exports` for the host.
import type { MultiSelectDeps, MultiSelectHandle, MultiSelectItem } from "opencode-shared/gui-psychoscript";

(function () {
const ui = require("@opencode/ui");

const { groupConversations, filterGroups } = require("./groups") as {
  groupConversations(rows: ThreadMessage[], projects: Map<string, string>, mySessionId: string | null): ConversationGroup[];
  filterGroups(groups: ConversationGroup[], participants: string[], projects: string[]): ConversationGroup[];
};
const { createMultiSelect } = require("opencode-shared/gui-psychoscript") as {
  createMultiSelect(deps: MultiSelectDeps): MultiSelectHandle;
};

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

/** List pane bounds (points): the splitPane clamp and the persisted width. */
const LIST_MIN = 220;
const LIST_MAX = 480;
const LIST_INITIAL = 300;
/** Below this body width the chat collapses to a single column. */
const NARROW_AT = 1000;
/** Conversation column cap — the margin fix for wide screens. */
const CONV_MAX_W = 760;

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
  const { Sessions, Store, I18n, Dialog, Toast } = ctx.services;
  const sig = ctx.CreateSignal();

  let messages: ThreadMessage[] = [];
  let loading = false;
  let error = "";
  /** Message ids whose text is expanded past the collapse point. */
  const expanded = new Set<number>();

  // Filter selections: OR inside one filter, AND between them; empty passes all.
  const selParticipants = new Set<string>();
  const selProjects = new Set<string>();

  // Which conversation the right column shows (null: the select hint).
  let selectedKey: string | null = null;

  // Layout state. The list width persists in the app Store (survives restarts
  // and dialog reopens); the body width comes from the detection surface —
  // the contract exposes no layout-width read (opencode-rune.md).
  const widthStore = Store.Value("threads.listWidth", LIST_INITIAL);
  let listWidth = LIST_INITIAL;
  let bodyWidth: number | null = null;

  function clampWidth(w: number): number {
    const max = Math.min(LIST_MAX, bodyWidth != null ? Math.floor(bodyWidth * 0.4) : LIST_MAX);
    return Math.max(LIST_MIN, Math.min(Math.round(w), max));
  }
  listWidth = clampWidth(widthStore.Get());

  function isNarrow(): boolean {
    return bodyWidth != null && bodyWidth < NARROW_AT;
  }

  // Session → project (directory basename) and the viewer's session, from the
  // host services; refreshed on every load.
  let projects = new Map<string, string>();
  let mySessionId: string | null = null;

  function refreshMeta(): void {
    const next = new Map<string, string>();
    for (const s of Sessions.List()) {
      if (s.directory) next.set(s.id, s.directory.split("/").pop() || s.directory);
    }
    projects = next;
    const routed = Sessions.Routed();
    mySessionId = routed ? routed.id : null;
  }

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
      refreshMeta();
    } catch (e) {
      error = errMessage(e);
    } finally {
      loading = false;
      sig.Fire();
    }
  }

  // A locale change repaints: the popover memo and the labels read T().
  I18n.Changed.Connect(() => sig.Fire());

  function toggleExpand(id: number): void {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
    sig.Fire();
  }

  function currentGroups(): ConversationGroup[] {
    return groupConversations(messages, projects, mySessionId);
  }

  function selectGroup(key: string | null): void {
    selectedKey = key;
    sig.Fire();
  }

  /**
   * Rename a participant: prompt for a creative nickname, then write it through
   * the RPC. An empty answer removes the nickname (the identity falls back to
   * `agent (model) - title`). The chat reloads so the new label shows up.
   */
  async function renameParticipant(p: GroupParticipant): Promise<void> {
    const name = await Dialog.PromptAsync({
      title: T("rename.title"),
      body: T("rename.hint"),
      placeholder: T("rename.placeholder"),
      confirmLabel: T("rename.submit"),
    });
    if (name === null || name === undefined) return; // cancelled
    const trimmed = name.trim();
    try {
      const result = await api.setNickname({ sessionId: p.id, name: trimmed });
      if (!result.ok) {
        Toast.Error(result.error === "too_long" ? T("rename.too_long") : T("rename.failed"));
        return;
      }
      Toast.Success(result.nickname === null ? T("rename.removed") : T("rename.done"));
      void load();
    } catch (e) {
      Toast.Error(T("rename.failed"), errMessage(e));
    }
  }

  /** The splitPane reports the divider position: bucketed mid-drag, exact on release. */
  function onResize(event: UiEvent): void {
    const size = event.size;
    if (typeof size === "number" && Number.isFinite(size)) {
      listWidth = clampWidth(size);
      // No sig.Fire(): the host already redraws the drag (live handles); the
      // Store write is what persists the width across reopens and restarts.
      widthStore.Set(listWidth);
    }
  }

  /**
   * The detection surface spans the body under the content: inert regions fall
   * through to it, and its events carry the body width — the only layout-width
   * source the contract exposes. Narrow mode switches on the first event.
   */
  function onDetect(event: UiEvent): void {
    const w = event.width;
    if (typeof w === "number" && w > 0 && w !== bodyWidth) {
      bodyWidth = w;
      listWidth = clampWidth(listWidth);
      sig.Fire();
    }
  }

  /* ---------- filter items (from the unfiltered groups) ---------- */

  function participantItems(groups: ConversationGroup[]): MultiSelectItem[] {
    const seen = new Map<string, MultiSelectItem>();
    for (const g of groups) {
      for (const p of g.participants) {
        if (!seen.has(p.id)) {
          seen.set(p.id, {
            id: p.id,
            text: p.label,
            description: p.project || undefined,
            color: sessionColor(p.id),
          });
        }
      }
    }
    return [...seen.values()];
  }

  function projectItems(groups: ConversationGroup[]): MultiSelectItem[] {
    const seen = new Set<string>();
    const items: MultiSelectItem[] = [];
    for (const g of groups) {
      for (const p of g.participants) {
        if (p.project && !seen.has(p.project)) {
          seen.add(p.project);
          items.push({ id: p.project, text: p.project });
        }
      }
    }
    return items;
  }

  const msParticipants = createMultiSelect({
    ctx,
    id: "participants",
    label: T("filters.participants"),
    clearLabel: T("filters.clear"),
    sig,
    items: () => participantItems(currentGroups()),
    selected: () => [...selParticipants],
    onToggle: (id, on) => {
      if (on) selParticipants.add(id);
      else selParticipants.delete(id);
      sig.Fire();
    },
    onClear: () => {
      selParticipants.clear();
      sig.Fire();
    },
  });

  const msProjects = createMultiSelect({
    ctx,
    id: "projects",
    label: T("filters.projects"),
    clearLabel: T("filters.clear"),
    sig,
    items: () => projectItems(currentGroups()),
    selected: () => [...selProjects],
    onToggle: (id, on) => {
      if (on) selProjects.add(id);
      else selProjects.delete(id);
      sig.Fire();
    },
    onClear: () => {
      selProjects.clear();
      sig.Fire();
    },
  });

  /* ---------- nodes ---------- */

  function headerNode(view: View, groupCount: number): UiNode {
    return ui.col({ w: "full", gap: 6, pad: 12 }, [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.icon("threads", { size: 16, color: "text-weak" }),
        ui.text(T("chat.title"), { size: 15, weight: "semibold", color: "text-strong" }),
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
      ui.row({ w: "full", gap: 8, align: "center" }, [
        msParticipants.trigger(view),
        msProjects.trigger(view),
        ui.box({ grow: 1 }),
        groupCount > 0
          ? ui.text(T("list.groupCount", { count: groupCount }), { size: 12, color: "text-faint" })
          : null,
      ]),
    ]);
  }

  function emptyNode(): UiNode {
    return ui.col({ w: "full", grow: 1, gap: 4, align: "center", justify: "center" }, [
      ui.icon("threads", { size: 24, color: "icon-weaker" }),
      ui.text(T("empty.title"), { size: 14, weight: "medium", color: "text-strong", textAlign: "center" }),
      ui.text(T("empty.hint"), { size: 12, color: "text-weak", textAlign: "center" }),
    ]);
  }

  function filteredEmptyNode(): UiNode {
    return ui.col({ w: "full", grow: 1, gap: 4, align: "center", justify: "center", pad: 12 }, [
      ui.icon("threads", { size: 20, color: "icon-weaker" }),
      ui.text(T("list.emptyFiltered"), { size: 13, color: "text-weak", textAlign: "center", wrap: true }),
    ]);
  }

  /** One conversation group as a list row: dots + labels, unread, activity. */
  function groupRow(view: View, g: ConversationGroup): UiNode {
    const p1 = g.participants[0]!;
    const p2 = g.participants[1] ?? null;
    const lines: (UiNode | null)[] = [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.box({ w: 8, h: 8, radius: 4, fill: sessionColor(p1.id) }),
        ui.text(p1.label, { size: 12, weight: "semibold", color: "text-strong", grow: 1, truncate: true }),
        g.unread > 0
          ? ui.pill({ text: T("group.unread", { count: g.unread }), tone: "warning" })
          : null,
      ]),
    ];
    if (p2) {
      lines.push(
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ w: 8, h: 8, radius: 4, fill: sessionColor(p2.id) }),
          ui.text(p2.label, { size: 12, color: "text-base", grow: 1, truncate: true }),
        ]),
      );
    }
    lines.push(
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.text(timeLabel(g.lastAt), { size: 11, color: "text-weaker" }),
        ui.box({ grow: 1 }),
        g.noReply ? ui.pill({ text: T("chip.noReply"), tone: "accent" }) : null,
        ui.text(T("messageCount", { count: g.count }), { size: 11, color: "text-faint" }),
      ]),
    );
    return ui.col(
      {
        key: `threads-group-${g.key}`,
        w: "full",
        gap: 3,
        pad: 8,
        radius: 8,
        selected: g.key === selectedKey,
        hover: "surface-hover",
        press: "surface-press",
        focusable: true,
        label: T("group.a11y", { a: p1.label, b: p2 ? p2.label : "" }),
        onPress: view.Handler(() => selectGroup(g.key)),
      },
      lines,
    );
  }

  function listPane(view: View, filtered: ConversationGroup[], groups: ConversationGroup[]): UiNode {
    return ui.col({ w: "full", grow: 1, pad: 8, gap: 4, fill: "surface-2" }, [
      groups.length === 0
        ? emptyNode()
        : filtered.length === 0
          ? filteredEmptyNode()
          : ui.virtualList({
              key: "threads-groups",
              w: "full",
              grow: 1,
              count: filtered.length,
              estimatedRowHeight: 88,
              gap: 4,
              version: sig.Version(),
              rowKey: (i) => `group:${filtered[i]!.key}`,
              renderRow: (i) => groupRow(view, filtered[i]!),
            }),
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

  /** The messages of one group, oldest first (the timeline is oldest-first). */
  function messagesInGroup(g: ConversationGroup): ThreadMessage[] {
    const a = g.participants[0]?.id ?? "";
    const b = g.participants[1]?.id ?? "";
    return messages.filter(
      (m) => (m.fromSession === a && m.toSession === b) || (m.fromSession === b && m.toSession === a),
    );
  }

  function conversationPane(
    view: View,
    group: ConversationGroup | null,
    byId: Map<number, ThreadMessage>,
    narrow: boolean,
  ): UiNode {
    if (!group) {
      return ui.col({ w: "full", grow: 1, gap: 4, align: "center", justify: "center" }, [
        ui.icon("threads", { size: 24, color: "icon-weaker" }),
        ui.text(T("conversation.hint"), { size: 13, color: "text-weak", textAlign: "center" }),
      ]);
    }

    const headerChildren: (UiNode | null)[] = [];
    if (narrow) {
      headerChildren.push(
        ui.iconButton({
          key: "threads-back",
          icon: "arrow-left",
          label: T("back"),
          variant: "ghost-muted",
          size: "small",
          onPress: view.Handler(() => selectGroup(null)),
        }),
      );
    }
    const p1 = group.participants[0]!;
    const p2 = group.participants[1] ?? null;
    // Per-participant rename affordance: a pencil that prompts for a creative
    // nickname (the user can rename any session; agents rename themselves via
    // threads.rename). Empty answer removes it.
    const pencil = (p: GroupParticipant): UiNode =>
      ui.iconButton({
        key: `threads-rename-${p.id}`,
        icon: "pencil-line",
        label: T("rename.button"),
        variant: "ghost-muted",
        size: "small",
        onPress: view.Handler(() => void renameParticipant(p)),
      });
    headerChildren.push(
      ui.box({ w: 8, h: 8, radius: 4, fill: sessionColor(p1.id) }),
      ui.text(p1.label, { size: 12, weight: "semibold", color: "text-strong", truncate: true }),
      pencil(p1),
      ui.icon("arrow-right", { size: 12, color: "text-weaker" }),
    );
    if (p2) {
      headerChildren.push(
        ui.box({ w: 8, h: 8, radius: 4, fill: sessionColor(p2.id) }),
        ui.text(p2.label, { size: 12, color: "text-base", truncate: true }),
        pencil(p2),
      );
    }
    headerChildren.push(ui.box({ grow: 1 }));
    if (group.unread > 0) {
      headerChildren.push(ui.pill({ text: T("group.unread", { count: group.unread }), tone: "warning" }));
    }

    const msgs = messagesInGroup(group);
    return ui.col({ w: "full", grow: 1, align: "center", pad: 12 }, [
      // The centered, capped column: the margin fix for wide screens.
      ui.col({ w: "full", maxW: CONV_MAX_W, grow: 1, gap: 8 }, [
        ui.row({ w: "full", gap: 6, align: "center", pad: 8, radius: 8, fill: "surface-1" }, headerChildren),
        msgs.length > 0
          ? ui.virtualList({
              key: "threads-chat",
              w: "full",
              grow: 1,
              count: msgs.length,
              estimatedRowHeight: 96,
              gap: 8,
              version: sig.Version(),
              rowKey: (i) => `threads:${msgs[i]!.id}`,
              renderRow: (i) => bubbleNode(view, msgs[i]!, byId),
            })
          : emptyNode(),
      ]),
    ]);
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

    const groups = currentGroups();
    const filtered = filterGroups(groups, [...selParticipants], [...selProjects]);
    const narrow = isNarrow();
    const selected = selectedKey != null ? groups.find((g) => g.key === selectedKey) ?? null : null;

    const byId = new Map<number, ThreadMessage>();
    for (const m of messages) byId.set(m.id, m);

    // The detection surface spans the body under the content: inert regions
    // fall through to it (the graph's proven pattern) and its events carry the
    // body width. No image, no handlers beyond the two width readers.
    const detect = ui.surface({
      key: "threads-detect",
      w: "full",
      h: "full",
      pin: { left: 0, top: 0 },
      onPointerMove: view.Handler(onDetect),
      onPointerDown: view.Handler(onDetect),
    });

    const header = headerNode(view, filtered.length);

    const body: UiNode = narrow
      ? selected
        ? conversationPane(view, selected, byId, true)
        : listPane(view, filtered, groups)
      : ui.splitPane(
          {
            key: "threads-split",
            w: "full",
            grow: 1,
            size: listWidth,
            minSize: LIST_MIN,
            maxSize: Math.min(LIST_MAX, bodyWidth != null ? Math.floor(bodyWidth * 0.4) : LIST_MAX),
            onResize: view.Handler(onResize),
          },
          [listPane(view, filtered, groups), conversationPane(view, selected, byId, false)],
        );

    return ui.col({ w: "full", h: "full", fill: "bg-base" }, [detect, header, body]);
  }

  return { render, load };
}

module.exports = { createChatBody };
})();