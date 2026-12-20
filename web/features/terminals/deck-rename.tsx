import { type RefObject, useRef } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { t as tr } from "../../i18n.ts";
import { isMacClient } from "../../keys.ts";
import { activeDeck, isEmoji, readDecks, renameDeck, type Workspace } from "./decks.ts";
import { sendIntent } from "./workspace-sync.tsx";

const SUGGESTED = ["🐛", "🚀", "🔍", "🧪", "🛠️", "📝", "🔥", "💡", "📦", "⭐"];

export type Editing = { id: string; name: string; icon: string | null; error: string | null };

// The popover that renames a Deck and sets its icon, opened from a tab or from "⋯".
export function DeckRename({
  editing,
  onEditing,
  anchor,
  placeholder,
}: {
  editing: Editing | null;
  onEditing: (editing: Editing | null) => void;
  anchor: RefObject<HTMLElement | null>;
  // The name the Deck takes when the field is left empty.
  placeholder: string;
}) {
  const nameField = useRef<HTMLInputElement>(null);
  const save = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (!editing) return;
    if (editing.icon && !isEmoji(editing.icon))
      return onEditing({ ...editing, error: tr("The icon must be a single emoji.") });
    // renameDeck returns the same workspace when it refuses the name.
    const rename = (s: Workspace) => renameDeck(s, editing.id, editing.name, editing.icon);
    const before = readDecks();
    const after = rename(before);
    if (after === before && editing.name.trim() !== "")
      return onEditing({
        ...editing,
        error: tr("Invalid name: up to 40 characters, no invisible characters."),
      });
    const name = activeDeck(after, editing.id).name;
    if (name !== activeDeck(before, editing.id).name)
      sendIntent({ kind: "rename", deck: editing.id, name }, rename);
    onEditing(null);
  };

  return (
    <Popover open={editing !== null} onOpenChange={(open) => !open && onEditing(null)}>
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent
        align="start"
        className="w-80"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          nameField.current?.focus();
          nameField.current?.select();
        }}
      >
        {editing && (
          <form
            className="flex flex-col gap-2 text-xs"
            onSubmit={save}
            onKeyDown={(e) => {
              // Keys typed here never reach the Deck's or the app's shortcuts.
              e.stopPropagation();
              if (e.key === "Escape") onEditing(null);
            }}
          >
            <fieldset className="flex flex-wrap items-center gap-1">
              <legend className="mb-1 text-ink-2">{tr("Icon")}</legend>
              {SUGGESTED.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={tr("Icon {emoji}", { emoji })}
                  aria-pressed={editing.icon === emoji}
                  className={`grid size-7 place-items-center rounded-sm text-[0.9375rem] hover:bg-[var(--hover)] ${editing.icon === emoji ? "bg-[var(--selected)] ring-1 ring-primary" : ""}`}
                  onClick={() => onEditing({ ...editing, icon: emoji, error: null })}
                >
                  {emoji}
                </button>
              ))}
              <input
                aria-label={tr("Deck icon")}
                title={
                  isMacClient()
                    ? tr("Any emoji: ⌃⌘Space opens the Mac picker")
                    : tr("Any emoji: Win+. opens the Windows picker")
                }
                placeholder="🙂"
                className="w-12 rounded-sm border border-line px-1 py-1 text-center text-[0.9375rem]"
                maxLength={16}
                value={editing.icon ?? ""}
                onChange={(e) =>
                  onEditing({ ...editing, icon: e.target.value.trim() || null, error: null })
                }
              />
              <button
                type="button"
                className="btn-ghost"
                disabled={!editing.icon}
                onClick={() => onEditing({ ...editing, icon: null, error: null })}
              >
                {tr("No icon")}
              </button>
            </fieldset>
            <label className="flex flex-col gap-1">
              <span className="text-ink-2">{tr("Name")}</span>
              <input
                ref={nameField}
                aria-label={tr("Deck name")}
                className="min-w-0 rounded-sm border border-line px-2 py-1"
                placeholder={placeholder}
                value={editing.name}
                maxLength={40}
                onChange={(e) => onEditing({ ...editing, name: e.target.value, error: null })}
              />
            </label>
            <p className="text-2xs text-ink-2">
              {tr("Empty: the deck takes the ticket or task of its terminals.")}
            </p>
            {editing.error && (
              <p role="alert" className="text-bad">
                {editing.error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => onEditing(null)}>
                {tr("Cancel")}
              </button>
              <button type="submit" className="btn">
                {tr("Save")}
              </button>
            </div>
          </form>
        )}
      </PopoverContent>
    </Popover>
  );
}
