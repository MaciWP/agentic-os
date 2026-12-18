import { createStore } from "./store.ts";

type UnloadTarget = Pick<Window, "addEventListener">;

// Unsaved text by key, kept outside React so closing an editor never drops it. While any is
// kept, a reload of the page asks first.
export function createDrafts<D>(
  target: UnloadTarget | undefined = typeof window === "undefined" ? undefined : window,
) {
  const drafts = createStore<ReadonlyMap<string, D>>(new Map());
  target?.addEventListener("beforeunload", (e) => {
    if (drafts.get().size > 0) e.preventDefault();
  });
  return {
    get: (key: string) => drafts.get().get(key),
    // null forgets the key's draft.
    keep(key: string, draft: D | null) {
      drafts.update((all) => {
        if (draft === null && !all.has(key)) return all;
        const next = new Map(all);
        if (draft !== null) next.set(key, draft);
        else next.delete(key);
        return next;
      });
    },
  };
}
