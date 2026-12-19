import { Tooltip as TooltipPrimitive } from "radix-ui";
import { createContext, type ReactElement, type ReactNode, useContext } from "react";
import { cn } from "../../lib/utils.ts";

// Mounted once in Shell so moving across adjacent icon buttons shares skipDelayDuration;
// standalone renders (unit tests) fall back to their own provider automatically.
const HasTooltipProvider = createContext(false);

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <HasTooltipProvider.Provider value={true}>
      <TooltipPrimitive.Provider delayDuration={250} skipDelayDuration={150}>
        {children}
      </TooltipPrimitive.Provider>
    </HasTooltipProvider.Provider>
  );
}

// A quick label over an icon button: shows on hover and on keyboard focus, after a short wait,
// where a native `title` takes a second. The child keeps its own aria-label for readers.
export function Tip({
  label,
  side = "top",
  className,
  children,
}: {
  label: ReactNode;
  side?: React.ComponentProps<typeof TooltipPrimitive.Content>["side"];
  className?: string;
  children: ReactElement;
}) {
  const hasProvider = useContext(HasTooltipProvider);
  const root = (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          data-slot="tooltip-content"
          side={side}
          sideOffset={4}
          className={cn(
            "float-glass z-50 max-w-64 rounded-md px-2.5 py-1 text-2xs text-ink duration-120 [animation-timing-function:var(--ease-out)] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
            className,
          )}
        >
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
  return hasProvider ? (
    root
  ) : (
    <TooltipPrimitive.Provider delayDuration={250} skipDelayDuration={150}>
      {root}
    </TooltipPrimitive.Provider>
  );
}
