import { type Language, LOCALES } from "../shared/language.ts";

// config.json's `language`, which the server writes into <html lang> (server/static.ts).
// Dates, numbers, sorting and what the user writes in (tasks, journal notes) follow LANGUAGE.
// The interface text follows UI_LANGUAGE (web/i18n.ts): the code is written in English and the
// Spanish comes from the dictionary. `qps` is a test language that only e2e/i18n.e2e.ts sets: it
// wraps every translated text in ⟦…⟧ to show what is not wrapped yet, and keeps the rest English,
// with Japanese dates and numbers so that they carry no Latin letters.
const lang = globalThis.document?.documentElement.lang;
export const UI_LANGUAGE: Language | "qps" = lang === "es" || lang === "qps" ? lang : "en";
export const LANGUAGE: Language = UI_LANGUAGE === "es" ? "es" : "en";
export const LOCALE = UI_LANGUAGE === "qps" ? "ja-JP" : LOCALES[LANGUAGE];
