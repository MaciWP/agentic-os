import { t as tr } from "./i18n.ts";

// Links from untrusted text (Jira content, a terminal program's output). Jira's open only as
// http(s): `safeHref`. A terminal's (`openLink`): http(s) in a new tab, `file:` through the server's
// checks, and the few app schemes in HANDED_OFF; anything else is refused with a notice.

export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

// The apps a terminal's link may be handed to: the browser still asks before it opens one. Any
// other scheme stays here, since the text that carries it is untrusted.
const HANDED_OFF = new Set([
  "mailto:",
  "vscode:",
  "vscode-insiders:",
  "cursor:",
  "zed:",
  "jetbrains:",
  "slack:",
]);

export type LinkHandlers = {
  notice: (message: string) => void;
  // A `file:` link: the server opens it on the Mac (terminals/open-path.ts).
  openPath: (target: string) => void;
  // http(s): a new tab, cut off from this page.
  open?: (href: string) => unknown;
  // A scheme in HANDED_OFF (vscode:, mailto:, slack:): the browser hands it to its app, asking first.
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
  else if (HANDED_OFF.has(url.protocol)) handOff(url.href);
  else notice(tr("This link does not open here; copy the address to open it elsewhere."));
}
