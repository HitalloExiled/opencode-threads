/**
 * Tests for the pure conversation grouping (src/gui/groups.ts).
 *
 * The module is ESM (esbuild bundles it into the GUI). The test reaches it
 * through `require` so the server-side typecheck — which lacks the Psychoscript
 * ambient declarations — never pulls in the GUI sources; the shapes are
 * mirrored locally.
 */

import { describe, expect, test } from "bun:test";

interface Row {
  id: number;
  fromSession: string;
  toSession: string;
  text: string;
  noReply: boolean;
  replyTo: number | null;
  createdAt: string;
  read: boolean;
  fromLabel: string;
  toLabel: string;
}

interface Participant {
  id: string;
  label: string;
  project: string;
}

interface Group {
  key: string;
  participants: Participant[];
  unread: number;
  lastAt: string;
  count: number;
  noReply: boolean;
}

const { groupConversations, filterGroups } = require("../src/gui/groups") as {
  groupConversations(rows: Row[], projects: Map<string, string>, my: string | null): Group[];
  filterGroups(groups: Group[], participants: string[], projects: string[]): Group[];
};

function row(over: Partial<Row>): Row {
  return {
    id: 1,
    fromSession: "ses_a",
    toSession: "ses_b",
    text: "oi",
    noReply: false,
    replyTo: null,
    createdAt: "2026-12-21T10:00:00.000Z",
    read: false,
    fromLabel: "executor - Alpha",
    toLabel: "build - Beta",
    ...over,
  };
}

const projects = new Map<string, string>([
  ["ses_a", "alpha"],
  ["ses_b", "beta"],
]);

describe("groupConversations", () => {
  test("A→B and B→A land in the same group, sorted by last activity", () => {
    const groups = groupConversations(
      [
        row({ id: 1, fromSession: "ses_b", toSession: "ses_a", createdAt: "2026-12-21T09:00:00.000Z" }),
        row({ id: 2, fromSession: "ses_a", toSession: "ses_b", createdAt: "2026-12-21T10:00:00.000Z" }),
        row({ id: 3, fromSession: "ses_c", toSession: "ses_a", createdAt: "2026-12-21T11:00:00.000Z", fromLabel: "Senior - G", toLabel: "executor - Alpha" }),
      ],
      projects,
      "ses_a",
    );
    expect(groups.length).toBe(2);
    expect(groups[0]!.key).toBe("ses_a|ses_c");
    expect(groups[0]!.lastAt).toBe("2026-12-21T11:00:00.000Z");
    expect(groups[1]!.key).toBe("ses_a|ses_b");
    expect(groups[1]!.count).toBe(2);
  });

  test("unread counts only messages addressed to the viewer and unread", () => {
    const groups = groupConversations(
      [
        row({ id: 1, toSession: "ses_a", read: false }),
        row({ id: 2, toSession: "ses_a", read: true }),
        row({ id: 3, toSession: "ses_b", read: false }),
      ],
      projects,
      "ses_a",
    );
    expect(groups[0]!.unread).toBe(1);
  });

  test("participants carry label and project; unknown session has empty project", () => {
    const groups = groupConversations(
      [row({ id: 1, fromSession: "ses_x", toSession: "ses_b", fromLabel: "build - X" })],
      projects,
      null,
    );
    const p = groups[0]!.participants.find((x) => x.id === "ses_x");
    expect(p?.label).toBe("build - X");
    expect(p?.project).toBe("");
    expect(groups[0]!.participants.find((x) => x.id === "ses_b")?.project).toBe("beta");
  });

  test("noReply mirrors the newest message of the group", () => {
    const groups = groupConversations(
      [
        row({ id: 1, noReply: true, createdAt: "2026-12-21T09:00:00.000Z" }),
        row({ id: 2, noReply: false, createdAt: "2026-12-21T10:00:00.000Z" }),
      ],
      projects,
      null,
    );
    expect(groups[0]!.noReply).toBe(false);
  });
});

describe("filterGroups", () => {
  const groups: Group[] = [
    { key: "ses_a|ses_b", participants: [{ id: "ses_a", label: "A", project: "alpha" }, { id: "ses_b", label: "B", project: "beta" }], unread: 0, lastAt: "2", count: 1, noReply: false },
    { key: "ses_a|ses_c", participants: [{ id: "ses_a", label: "A", project: "alpha" }, { id: "ses_c", label: "C", project: "gamma" }], unread: 0, lastAt: "3", count: 1, noReply: false },
  ];

  test("empty selections pass everything", () => {
    expect(filterGroups(groups, [], []).length).toBe(2);
  });

  test("OR inside one filter", () => {
    expect(filterGroups(groups, ["ses_b", "ses_c"], []).map((g) => g.key)).toEqual(["ses_a|ses_b", "ses_a|ses_c"]);
  });

  test("AND between participant and project filters", () => {
    expect(filterGroups(groups, ["ses_a"], ["gamma"]).map((g) => g.key)).toEqual(["ses_a|ses_c"]);
    expect(filterGroups(groups, ["ses_a"], ["alpha"]).map((g) => g.key)).toEqual(["ses_a|ses_b", "ses_a|ses_c"]);
  });
});