// Links from untrusted text (Jira content, a terminal program's output) open only as http(s).

export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

// Opens a link in a new tab, cut off from this page; any other scheme (`file:`, `javascript:`)
// is refused with a notice, since a click that does nothing looks broken.
export function openLink(
  uri: string,
  notice: (message: string) => void,
  open: (href: string) => unknown = (href) => window.open(href, "_blank", "noopener,noreferrer"),
): void {
  const href = safeHref(uri);
  if (href) open(href);
  else notice("Only http and https links open here; copy the address to open it elsewhere.");
}
