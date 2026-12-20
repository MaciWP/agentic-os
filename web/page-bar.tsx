import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

// The room in the app's top bar, after the main menu, that holds the page's own bar.
export const PageBarSlot = createContext<HTMLElement | null>(null);

// A page's title and controls, shown in the top bar after the main menu, so every page puts them
// in the same place. Outside the Shell (unit tests) there is no slot and the bar shows in place.
export function PageBar({ children }: { children: ReactNode }) {
  const slot = useContext(PageBarSlot);
  if (!slot)
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2">
        {children}
      </div>
    );
  return createPortal(children, slot);
}

// A page's name at the start of its bar: the same size on every page. From md the main menu's
// open page already names it, so it is there for screen readers only.
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="shrink-0 text-[0.9375rem] font-semibold md:sr-only">{children}</h1>;
}
