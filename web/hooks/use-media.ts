import { useEffect, useState } from "react";

// Reactive CSS media-query hook shared across pages and the shell.
export function useMedia(query: string) {
  const [matches, set] = useState(
    () => typeof matchMedia !== "undefined" && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const media = matchMedia(query);
    const update = () => set(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export const useNarrow = () => useMedia("(max-width: 767px)");
// Where the dock shows: a narrow screen or a touch screen (its `pointer-coarse` / `max-md`).
export const useTouchLayout = () => useMedia("(max-width: 767px), (pointer: coarse)");
// A phone or a tablet: touch only. Not a narrow desktop window, which still takes what it opens.
export const PHONE = "(hover: none) and (pointer: coarse)";
export const usePhone = () => useMedia(PHONE);
