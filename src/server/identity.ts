/**
 * Session identity composition (Rafael, s10): the human-facing label for a
 * session is `agent (model) - session`, so the chat and the tool outputs name
 * WHO is speaking (agent) and WHAT runs behind it (model), not just the title.
 * Fallbacks keep it readable: no title → directory basename → id; no agent →
 * title only.
 */

export type SessionIdentity = {
  id: string;
  title: string;
  agent: string;
  directory: string;
  model: string;
};

/** Model display string from the session's model struct (`id` + optional variant). */
export function modelLabel(model: { id?: unknown; variant?: unknown } | undefined): string {
  if (!model) return "";
  const base = model.id != null ? String(model.id) : "";
  const variant = model.variant != null ? String(model.variant) : "";
  if (!base) return variant;
  if (!variant || base.endsWith(`:${variant}`)) return base;
  return `${base}:${variant}`;
}

/** `agent (model) - session`, with title/dir/id fallbacks; `id` when unknown. */
export function identityLabel(found: SessionIdentity | undefined, id: string): string {
  if (!found) return id;
  const dir = found.directory ? found.directory.split("/").pop() || found.directory : "";
  const session = found.title || dir || id;
  if (!found.agent) return session;
  return found.model ? `${found.agent} (${found.model}) - ${session}` : `${found.agent} - ${session}`;
}