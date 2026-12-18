import { t as tr } from "./i18n.ts";

// Links from untrusted text (Jira content, a terminal program's output). Jira's open only as
// http(s): `safeHref`. A terminal's open as the Mac would: `openLink`.

export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

// Schemes that run or read inside the browser itself, never handed to an app.
const REFUSED = new Set([
  "javascript:",
  "data:",
  "blob:",
  "vbscript:",
  "about:",
  "chrome:",
  "view-source:",
  "filesystem:",
]);

export type LinkHandlers = {
  notice: (message: string) => void;
  // A `file:` link: the server opens it on the Mac (terminals/open-path.ts).
  openPath: (target: string) => void;
  // http(s): a new tab, cut off from this page.
  open?: (href: string) => unknown;
  // Any other scheme (vscode:, mailto:, slack:): the browser hands it to its app, asking first.
  handOff?: (href: string) => void;
};

const newTab = (href: string) => window.open(href, "_blank", "noopener,noreferrer");

function clickAway(href: string) {
  const a = document.createElement("a");
  a.href = href;
  a.rel = "noopener noreferrer";
  a.click();
}

export function openLink(
  uri: string,
  { notice, openPath, open = newTab, handOff = clickAway }: LinkHandlers,
): void {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    notice(tr("This link does not open here; copy the address to open it elsewhere."));
    return;
  }
  if (url.protocol === "https:" || url.protocol === "http:") open(url.href);
  else if (url.protocol === "file:") openPath(uri);
  else if (REFUSED.has(url.protocol))
    notice(tr("This link does not open here; copy the address to open it elsewhere."));
  else handOff(url.href);
}
