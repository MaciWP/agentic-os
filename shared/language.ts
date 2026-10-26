// config.json's `language`: dates and numbers, dictation, and what agents write for the user.
// The interface text is English either way.
export const LANGUAGES = ["en", "es"] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_NAME: Record<Language, string> = { en: "English", es: "Spanish" };
export const LOCALES: Record<Language, string> = { en: "en-US", es: "es-ES" };
