import { isValidElement, type ReactNode, useEffect, useState } from "react";
import type { Components } from "react-markdown";
import { t as tx } from "../../i18n.ts";
import { createStore } from "../../store.ts";
import { usePainted } from "../code/highlight.ts";
import { PRE, SERVER_TEXT } from "./prose.tsx";

// A fenced block of an agent's answer, richer than the terminal draws it: code in its
// language's colours (the code tile's highlighter, in its worker), and a ```mermaid block as
// the diagram it describes. Plain until painted, and plain for a language no grammar knows.

// A fence names a language; the highlighter picks its grammar from a file name.
const FENCE = /language-([\w+#.-]+)/;
const fenceOf = (children: ReactNode): { lang: string; text: string } | null => {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return null;
  const { className, children: text } = children.props;
  if (typeof text !== "string") return null;
  return {
    lang: FENCE.exec(className ?? "")?.[1]?.toLowerCase() ?? "",
    text: text.replace(/\n$/, ""),
  };
};

function Code({ lang, text }: { lang: string; text: string }) {
  const painted = usePainted(`fence.${lang || "txt"}`, text);
  return (
    <pre {...SERVER_TEXT} className={PRE} data-lang={painted?.lang ?? undefined}>
      <code>
        {painted?.tokens
          ? painted.tokens.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines of a fixed text
              <span key={i}>
                {line.map((t, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: tokens of a fixed line
                  <span key={j} style={t.color ? { color: t.color } : undefined}>
                    {t.content}
                  </span>
                ))}
                {"\n"}
              </span>
            ))
          : text}
      </code>
    </pre>
  );
}

// One load of the library, at the first diagram: it is large and most chats draw none. Its
// promise and the count that names each drawing are this module's state (ADR 0013).
type Library = typeof import("mermaid").default;
const library = createStore<Promise<Library> | null>(null);
const serial = createStore(0);
const mermaid = () => {
  const known = library.get();
  if (known) return known;
  const next = import("mermaid").then(({ default: m }) => {
    // `strict`: no script, no click handler and no HTML label of the diagram's own runs.
    // `suppressErrorRendering`: a source that does not parse must not leave Mermaid's own error
    // drawing on the page; the reader shows the source instead.
    m.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "dark",
      suppressErrorRendering: true,
    });
    return m;
  });
  // A load that failed (offline, a deploy in between) is tried again at the next diagram.
  next.catch(() => library.set(null));
  library.set(next);
  return next;
};
// Drawn once per source: the reader reads the conversation again every few seconds.
const KEEP = 40;
const drawn = new Map<string, string>();
async function draw(source: string): Promise<string> {
  const known = drawn.get(source);
  if (known) return known;
  const m = await mermaid();
  serial.update((n) => n + 1);
  const { svg } = await m.render(`mermaid-${serial.get()}`, source);
  // A huge drawing is not kept: it is drawn again when its post shows again.
  if (svg.length > 200_000) return svg;
  if (drawn.size >= KEEP) drawn.delete(drawn.keys().next().value ?? "");
  drawn.set(source, svg);
  return svg;
}

function Diagram({ source }: { source: string }) {
  const [state, setState] = useState<{ source: string; svg?: string; error?: string }>(() => ({
    source,
    svg: drawn.get(source),
  }));
  useEffect(() => {
    let live = true;
    draw(source).then(
      (svg) => live && setState({ source, svg }),
      (e: unknown) =>
        live && setState({ source, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [source]);
  const now = state.source === source ? state : { source };
  if (now.error)
    return (
      <div className="min-w-0">
        <p role="status" className="mb-1 text-[0.86em] text-warn">
          {tx("The diagram could not be drawn; this is its source.")}
        </p>
        <Code lang="mermaid" text={source} />
      </div>
    );
  if (!now.svg) return <Code lang="mermaid" text={source} />;
  return (
    <figure data-diagram className="min-w-0">
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a wide diagram scrolls sideways, by keyboard too
        tabIndex={0}
        role="img"
        aria-label={tx("Diagram: {name}", { name: source.trim().split("\n", 1)[0] ?? "" })}
        className="overflow-x-auto rounded-md border border-line bg-panel px-3 py-3 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
      >
        {/* The document's labels carry the mark; the label above is the app's. */}
        <div
          {...SERVER_TEXT}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: Mermaid's own SVG, built under securityLevel "strict" (sanitised labels, no scripts)
          dangerouslySetInnerHTML={{ __html: now.svg }}
        />
      </div>
      <details className="mt-1 text-[0.86em]">
        <summary className="w-fit cursor-pointer rounded-sm text-ink-2 hover:text-ink">
          {tx("View source")}
        </summary>
        <div className="mt-1">
          <Code lang="mermaid" text={source} />
        </div>
      </details>
    </figure>
  );
}

// For `Prose`'s `components`: a fenced block drawn rich; anything else in a `pre` as it was.
export const RICH_CODE: Components = {
  pre: ({ node: _, children, ...p }) => {
    const fence = fenceOf(children);
    if (!fence)
      return (
        <pre {...SERVER_TEXT} className={PRE} {...p}>
          {children}
        </pre>
      );
    return fence.lang === "mermaid" ? (
      <Diagram source={fence.text} />
    ) : (
      <Code lang={fence.lang} text={fence.text} />
    );
  },
};
