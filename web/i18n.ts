import { ZONES } from "./i18n/es/index.ts";
import { UI_LANGUAGE } from "./locale.ts";

// The interface text in the user's language (plan 011). The code is written in English and the
// English text is the key: t("Open terminal") shows "Abrir terminal" when the language is es.
// A text the dictionary lacks shows in English, so a missing translation never breaks a screen.
// Every argument is a string literal: web/i18n.test.ts reads them from the source to check that
// each one has its Spanish entry.

export type Vars = Readonly<Record<string, string | number>>;
type Options = Vars & { readonly ctx?: string };
export type Dictionary = Readonly<Record<string, string>>;

// gettext's msgctxt separator: "All" + CTX + "images" is the key of "All" said of images, so the
// same English word can take two translations (gender, two senses).
export const CTX = "\u0004";

// Built once, when this module loads. Every module that calls t() imports this one, so the
// dictionary is in place before any of them builds a label table at load.
// ponytail: the Spanish ships in every bundle, en included; load it per language when a third
// language arrives or web/i18n/es passes about 200 KB.
const dictionary: Dictionary =
  UI_LANGUAGE === "es" ? Object.assign({}, ...Object.values(ZONES)) : {};

function fill(text: string, vars: Vars | undefined) {
  if (!vars) return text;
  return text.replaceAll(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

export function t(text: string, options?: Options) {
  if (UI_LANGUAGE === "qps") return `⟦${fill(text, options)}⟧`;
  const key = options?.ctx ? `${text}${CTX}${options.ctx}` : text;
  return fill(UI_LANGUAGE === "es" ? (dictionary[key] ?? text) : text, options);
}

// Each English form is its own key. A category the forms lack takes `other`: Spanish says
// `many` for 1e6, which English has no form for.
type Forms = { readonly one: string; readonly other: string };
const rules = new Intl.PluralRules(UI_LANGUAGE === "es" ? "es" : "en");

export function plural(n: number, forms: Forms, options?: Options) {
  const form = rules.select(n) === "one" ? forms.one : forms.other;
  return t(form, { n, ...options });
}
