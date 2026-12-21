/**
 * Pure grouping of the direct-message timeline into conversation groups.
 *
 * Phase 1 is threadless, so a group is the unordered pair of participants of
 * the 1-a-1 messages (Fase 2 will swap the source to threads without changing
 * this shape). Everything here is pure: the body feeds it the RPC timeline rows
 * plus a session→project map (from `Sessions.List()`) and the viewer's session
 * id, and gets groups back sorted by last activity.
 *
 * Loader-safe: the desktop GUI loader parses gui/*.ts with an erasable-syntax
 * transpiler and rejects `export =`, so this file is an IIFE ending in
 * `module.exports =` (same pattern as rpc/body/init).
 */
(function () {
  // The participant/group shapes are ambient (gui/types.d.ts), shared with
  // the body and the tests.

  /** Groups the timeline rows by participant pair, newest activity first. */
  function groupConversations(
    rows: ThreadMessage[],
    projects: Map<string, string>,
    mySessionId: string | null,
  ): ConversationGroup[] {
    const byKey = new Map<string, ConversationGroup>();
    for (const row of rows) {
      const ids = [row.fromSession, row.toSession].sort();
      const key = ids.join("|");
      let group = byKey.get(key);
      if (!group) {
        group = { key, participants: [], unread: 0, lastAt: row.createdAt, count: 0, noReply: false };
        byKey.set(key, group);
      }
      group.count += 1;
      if (row.createdAt > group.lastAt) {
        group.lastAt = row.createdAt;
        group.noReply = row.noReply;
      }
      if (mySessionId != null && row.toSession === mySessionId && !row.read) group.unread += 1;
      for (const [id, label] of [
        [row.fromSession, row.fromLabel],
        [row.toSession, row.toLabel],
      ] as [string, string][]) {
        if (!group.participants.some((p) => p.id === id)) {
          group.participants.push({ id, label, project: projects.get(id) ?? "" });
        }
      }
    }
    return [...byKey.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0));
  }

  /**
   * Filter groups by the multiselect selections: OR inside one filter
   * (any selected participant / project), AND between the two filters. An
   * empty selection passes everything.
   */
  function filterGroups(
    groups: ConversationGroup[],
    participants: string[],
    projects: string[],
  ): ConversationGroup[] {
    return groups.filter((g) => {
      const byParticipant =
        participants.length === 0 || g.participants.some((p) => participants.includes(p.id));
      const byProject =
        projects.length === 0 || g.participants.some((p) => projects.includes(p.project));
      return byParticipant && byProject;
    });
  }

  module.exports = { groupConversations, filterGroups };
})();