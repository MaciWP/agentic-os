// config.json's `language`: dates and numbers, dictation, what agents write for the user, and the
// interface text. The code is written in English; the Spanish comes from the dictionary
// (web/i18n.ts, plan 011), and a text it lacks shows in English.
export const LANGUAGES = ["en", "es"] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_NAME: Record<Language, string> = { en: "English", es: "Spanish" };
export const LOCALES: Record<Language, string> = { en: "en-US", es: "es-ES" };
