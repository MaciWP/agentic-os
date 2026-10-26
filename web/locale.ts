import { type Language, LOCALES } from "../shared/language.ts";

// config.json's `language`, which the server writes into <html lang> (server/static.ts).
// Dates, numbers, sorting and what the user writes in (tasks, journal notes) follow it; the
// interface text is English either way.
export const LANGUAGE: Language = globalThis.document?.documentElement.lang === "es" ? "es" : "en";
export const LOCALE = LOCALES[LANGUAGE];
