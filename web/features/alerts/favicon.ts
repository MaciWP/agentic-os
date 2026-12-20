// The tab's icon: the app's mark, with the number of things waiting on the user in an amber
// badge, so a tab among many still says it. Drawn as SVG; there is no icon file to ship.

// "Orbit" in ink inside an outlined square, as `.brand-mark` in tokens.css draws it, on the
// background so it reads on a light or a dark tab bar (in hex: a data URL sees no CSS variables,
// so the tab keeps the default ink, not the block accent).
const MARK =
  '<rect x="1" y="1" width="30" height="30" rx="5" fill="#111213" stroke="#ecedef" stroke-width="2"/>' +
  '<g transform="translate(4 4)" fill="#ecedef"><circle cx="12" cy="12.6" r="6.6" fill="none" stroke="#ecedef" stroke-width="1.8" opacity="0.6"/>' +
  '<circle cx="12" cy="6" r="2.9"/><circle cx="6.3" cy="15.9" r="2.9"/><circle cx="17.7" cy="15.9" r="2.9"/></g>';

export function faviconSvg(count: number): string {
  const badge =
    count > 0
      ? '<circle cx="24" cy="8" r="8" fill="#f2a93b" stroke="#111213" stroke-width="2"/>' +
        `<text x="24" y="12" font-family="system-ui,sans-serif" font-size="${count > 9 ? 9 : 12}" font-weight="700" text-anchor="middle" fill="#111213">${count > 9 ? "9+" : count}</text>`
      : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${MARK}${badge}</svg>`;
}

export function setFavicon(count: number) {
  let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.append(link);
  }
  link.type = "image/svg+xml";
  link.href = `data:image/svg+xml,${encodeURIComponent(faviconSvg(count))}`;
}
