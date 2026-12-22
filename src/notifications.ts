/**
 * Localized copy for the threads plugin: the synthetic wake notices written
 * into the recipient's session, the tool error/success messages returned to the
 * agent, and the inbox/log formatting. PT-BR + EN-US, EN-US as the fallback
 * (matching the rest of the suite). The locale comes from the plugin storage
 * (the GUI writes the interface locale); unknown locales fall back to EN-US.
 */

export type NotificationLocale = "pt-br" | "en-us";

const EN: Record<string, string> = {
  // Wake notices (synthetic messages in the recipient's session).
  "notice.reply":
    "New direct message from {0}. Call threads.inbox to read it and reply with threads.send.",
  "notice.noreply":
    "New direct message from {0} (no reply expected). Call threads.inbox to read it.",

  // Tool errors.
  "error.self_send": "Cannot send a message to yourself.",
  "error.session_not_found": "Session '{0}' was not found. Use threads.sessions to list sessions.",
  "error.rate_limited":
    "Rate limit reached: too many messages in the last minute. Wait and try again.",
  "error.empty_text": "Message text is empty.",
  "error.text_too_long": "Message is too long (max {0} characters).",
  "error.reply_not_found": "The message '{0}' you are replying to was not found.",
  "error.empty_nickname": "Nickname is empty.",
  "error.nickname_too_long": "Nickname is too long (max {0} characters).",
  "error.store": "Could not access the threads database: {0}",

  // Tool success / results.
  "send.sent":
    "Message sent to {0} (id {1}). The recipient was woken and will pull it with threads.inbox.",
  "rename.done":
    "This session is now nicknamed '{0}'. The nickname replaces the default identity in threads.",
  "sessions.header": "Sessions:",
  "sessions.none": "No sessions found.",
  "sessions.current": "(current)",
  "inbox.header": "{0} unread message(s):",
  "inbox.none": "No unread messages.",
  "log.header": "Recent messages ({0}):",
  "log.none": "No messages yet.",

  // Inline message markers (inbox/log lines).
  "msg.noReply": "[no reply]",
  "msg.replyTo": "[reply #{0}]",
};

const PT: Record<string, string> = {
  "notice.reply":
    "Nova mensagem direta de {0}. Chame threads.inbox para lê-la e responda com threads.send.",
  "notice.noreply":
    "Nova mensagem direta de {0} (sem espera de resposta). Chame threads.inbox para lê-la.",

  "error.self_send": "Não é possível enviar uma mensagem para si mesmo.",
  "error.session_not_found": "A sessão '{0}' não foi encontrada. Use threads.sessions para listar as sessões.",
  "error.rate_limited":
    "Limite de rate atingido: mensagens demais no último minuto. Aguarde e tente novamente.",
  "error.empty_text": "O texto da mensagem está vazio.",
  "error.text_too_long": "A mensagem é muito longa (máximo {0} caracteres).",
  "error.reply_not_found": "A mensagem '{0}' que você está respondendo não foi encontrada.",
  "error.empty_nickname": "O nickname está vazio.",
  "error.nickname_too_long": "O nickname é muito longo (máximo {0} caracteres).",
  "error.store": "Não foi possível acessar o banco de threads: {0}",

  "send.sent":
    "Mensagem enviada para {0} (id {1}). O destinatário foi despertado e vai puxá-la com threads.inbox.",
  "rename.done":
    "Esta sessão agora se chama '{0}'. O nickname substitui a identidade padrão no threads.",
  "sessions.header": "Sessões:",
  "sessions.none": "Nenhuma sessão encontrada.",
  "sessions.current": "(atual)",
  "inbox.header": "{0} mensagem(ns) não lida(s):",
  "inbox.none": "Nenhuma mensagem não lida.",
  "log.header": "Mensagens recentes ({0}):",
  "log.none": "Nenhuma mensagem ainda.",

  "msg.noReply": "[sem resposta]",
  "msg.replyTo": "[resposta #{0}]",
};

const TABLES: Record<NotificationLocale, Record<string, string>> = {
  "en-us": EN,
  "pt-br": PT,
};

/** PT-* locales get pt-br; everything else (including unknown) gets en-us. */
export function notificationLocale(raw?: string | null): NotificationLocale {
  return (raw ?? "").toLowerCase().startsWith("pt") ? "pt-br" : "en-us";
}

export function tn(locale: NotificationLocale, key: string, ...args: unknown[]): string {
  let value = TABLES[locale]?.[key] ?? EN[key] ?? key;
  args.forEach((arg, index) => {
    value = value.replaceAll(`{${index}}`, String(arg));
  });
  return value;
}