/**
 * Server i18n tests (src/server/notifications.ts): locale resolution and the PT-BR /
 * EN-US tables with placeholder substitution and the EN-US fallback.
 */

import { describe, expect, test } from "bun:test";
import { notificationLocale, tn, type NotificationLocale } from "../src/server/notifications";

describe("notificationLocale", () => {
  test("PT-* locales resolve to pt-br (case-insensitive)", () => {
    expect(notificationLocale("pt-br")).toBe("pt-br");
    expect(notificationLocale("pt-BR")).toBe("pt-br");
    expect(notificationLocale("pt")).toBe("pt-br");
    expect(notificationLocale("PT")).toBe("pt-br");
  });

  test("everything else (and unknown / null) falls back to en-us", () => {
    expect(notificationLocale("en-us")).toBe("en-us");
    expect(notificationLocale("en")).toBe("en-us");
    expect(notificationLocale("es")).toBe("en-us");
    expect(notificationLocale("")).toBe("en-us");
    expect(notificationLocale(null)).toBe("en-us");
    expect(notificationLocale(undefined)).toBe("en-us");
  });
});

describe("tn", () => {
  test("EN-US table renders with placeholders", () => {
    expect(tn("en-us", "notice.reply", "Alpha")).toBe(
      "New direct message from Alpha. Call threads.inbox to read it and reply with threads.send.",
    );
    expect(tn("en-us", "error.text_too_long", 4000)).toBe("Message is too long (max 4000 characters).");
  });

  test("PT-BR table renders with placeholders", () => {
    expect(tn("pt-br", "notice.reply", "Alpha")).toBe(
      "Nova mensagem direta de Alpha. Chame threads.inbox para lê-la e responda com threads.send.",
    );
    expect(tn("pt-br", "error.self_send")).toBe("Não é possível enviar uma mensagem para si mesmo.");
  });

  test("substitutes every indexed placeholder", () => {
    expect(tn("en-us", "send.sent", "B", 42)).toBe(
      "Message sent to B (id 42). The recipient was woken and will pull it with threads.inbox.",
    );
  });

  test("renders the nickname messages in both locales", () => {
    expect(tn("en-us", "rename.done", "Falcon")).toBe(
      "This session is now nicknamed 'Falcon'. The nickname replaces the default identity in threads.",
    );
    expect(tn("pt-br", "rename.done", "Falcão")).toBe(
      "Esta sessão agora se chama 'Falcão'. O nickname substitui a identidade padrão no threads.",
    );
    expect(tn("en-us", "error.nickname_too_long", 32)).toBe(
      "Nickname is too long (max 32 characters).",
    );
    expect(tn("pt-br", "error.empty_nickname")).toBe("O nickname está vazio.");
  });

  test("unknown key falls through to the key itself", () => {
    expect(tn("en-us", "does.not.exist")).toBe("does.not.exist");
    expect(tn("pt-br", "does.not.exist")).toBe("does.not.exist");
  });

  test("every key exists in both tables", () => {
    // The EN table is the source of truth; PT must cover the same keys so no
    // PT-BR user ever sees an English string (or the raw key).
    const keys = [
      "notice.reply",
      "notice.noreply",
      "error.self_send",
      "error.session_not_found",
      "error.rate_limited",
      "error.empty_text",
      "error.text_too_long",
      "error.reply_not_found",
      "error.empty_nickname",
      "error.nickname_too_long",
      "error.store",
      "send.sent",
      "rename.done",
      "sessions.header",
      "sessions.none",
      "sessions.current",
      "inbox.header",
      "inbox.none",
      "log.header",
      "log.none",
      "msg.noReply",
      "msg.replyTo",
    ];
    for (const key of keys) {
      const en = tn("en-us", key);
      const pt = tn("pt-br", key);
      expect(en, `en missing ${key}`).not.toBe(key);
      expect(pt, `pt missing ${key}`).not.toBe(key);
    }
  });
});