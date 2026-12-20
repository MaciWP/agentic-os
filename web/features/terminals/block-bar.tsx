import { type RefObject, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { BLOCK_COLORS, type BlockColor } from "../../../shared/workspace.ts";
import { t as tr } from "../../i18n.ts";
import { addBlock, dropBlock, editBlock, mergeProposal, type Proposal } from "./deck-blocks.ts";
import { readDecks } from "./decks.ts";
import { sendIntent } from "./workspace-sync.tsx";

// A block goes; its Decks stay, out of any block.
export const removeBlock = (id: string) =>
  sendIntent({ kind: "block-remove", block: id }, (s) => dropBlock(s, id));

// What a swatch is called: the colour it draws, which differs from the key for green, amber and
// rose (tokens.css).
const COLOR_NAMES: Record<BlockColor, string> = {
  slate: tr("Gray"),
  blue: tr("Blue"),
  green: tr("Teal"),
  amber: tr("Indigo"),
  rose: tr("Magenta"),
  violet: tr("Violet"),
};

function Swatches({ value, onPick }: { value: BlockColor; onPick: (c: BlockColor) => void }) {
  return (
    <div className="flex gap-1">
      {BLOCK_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          data-block={c}
          aria-label={tr("Color {name}", { name: COLOR_NAMES[c] })}
          aria-pressed={value === c}
          title={COLOR_NAMES[c]}
          onClick={() => onPick(c)}
          className={`grid size-7 place-items-center rounded-sm hover:bg-[var(--hover)] ${value === c ? "bg-[var(--selected)] ring-1 ring-primary" : ""}`}
        >
          <span className="size-3 rounded-full bg-[var(--blk)]" />
        </button>
      ))}
    </div>
  );
}

// What the block popover edits: a new block (id not in the workspace yet) or an existing one.
// `deck` is the Deck a new block takes in.
export type BlockEditing = {
  id: string;
  name: string;
  color: BlockColor;
  deck?: string;
  isNew: boolean;
};

export function BlockEditor({
  editing,
  onEditing,
  anchor,
}: {
  editing: BlockEditing | null;
  onEditing: (editing: BlockEditing | null) => void;
  anchor: RefObject<HTMLElement | null>;
}) {
  const nameField = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setError(null);
    onEditing(null);
  };
  const save = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (!editing) return;
    const name = editing.name.trim();
    if (!name || name.length > 40 || /[\p{Cc}\p{Cf}]/u.test(name))
      return setError(tr("Invalid name: 1 to 40 characters, no invisible characters."));
    if (editing.isNew) {
      const block = { id: editing.id, name, color: editing.color };
      const decks = editing.deck ? [editing.deck] : [];
      sendIntent({ kind: "block-create", block: block.id, name, color: block.color, decks }, (s) =>
        addBlock(s, block, decks),
      );
    } else {
      const was = readDecks().blocks?.find((b) => b.id === editing.id);
      if (was && (was.name !== name || was.color !== editing.color))
        sendIntent({ kind: "block-update", block: editing.id, name, color: editing.color }, (s) =>
          editBlock(s, editing.id, { name, color: editing.color }),
        );
    }
    close();
  };
  const remove = () => {
    if (!editing) return;
    removeBlock(editing.id);
    close();
  };

  return (
    <Popover open={editing !== null} onOpenChange={(open) => !open && close()}>
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent
        align="start"
        className="w-80"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          nameField.current?.focus();
          nameField.current?.select();
        }}
        // Opened from "Move to block", the closing submenu hands the focus back to its
        // unmounting trigger, and that focus leaving would close the editor at once. A click
        // outside or Esc still close it.
        onFocusOutside={(e) => e.preventDefault()}
      >
        {editing && (
          <form
            aria-label={editing.isNew ? tr("New block") : tr("Edit block")}
            className="flex flex-col gap-2 text-xs"
            onSubmit={save}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="text-ink-2">{tr("Block name")}</span>
              <input
                ref={nameField}
                aria-label={tr("Block name")}
                className="min-w-0 rounded-sm border border-line px-2 py-1"
                placeholder={tr("Work, Personal…")}
                value={editing.name}
                maxLength={40}
                onChange={(e) => {
                  setError(null);
                  onEditing({ ...editing, name: e.target.value });
                }}
              />
            </label>
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-ink-2">{tr("Color")}</legend>
              <Swatches
                value={editing.color}
                onPick={(color) => onEditing({ ...editing, color })}
              />
            </fieldset>
            {error && (
              <p role="alert" className="text-bad">
                {error}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              {!editing.isNew && (
                <button
                  type="button"
                  className="btn-ghost mr-auto"
                  title={tr("Its decks stay, with no block")}
                  onClick={remove}
                >
                  {tr("Delete block")}
                </button>
              )}
              <button type="button" className="btn-ghost" onClick={close}>
                {tr("Cancel")}
              </button>
              <button type="submit" className="btn">
                {editing.isNew ? tr("Create") : tr("Save")}
              </button>
            </div>
          </form>
        )}
      </PopoverContent>
    </Popover>
  );
}

// "Organize by project": the proposed blocks, each renamed, recoloured or merged into
// another before "Apply" creates them.
export function OrganizeBlocks({
  proposal,
  onProposal,
  anchor,
  deckLabel,
}: {
  proposal: Proposal[] | null;
  onProposal: (proposal: Proposal[] | null) => void;
  anchor: RefObject<HTMLElement | null>;
  deckLabel: (id: string) => string;
}) {
  const apply = () => {
    for (const p of proposal ?? []) {
      const name = p.name.trim().slice(0, 40) || p.key.slice(0, 40);
      const block = { id: crypto.randomUUID(), name, color: p.color };
      sendIntent(
        { kind: "block-create", block: block.id, name, color: p.color, decks: p.decks },
        (s) => addBlock(s, block, p.decks),
      );
    }
    onProposal(null);
  };
  const change = (key: string, patch: Partial<Proposal>) =>
    onProposal((proposal ?? []).map((p) => (p.key === key ? { ...p, ...patch } : p)));

  return (
    <Popover open={proposal !== null} onOpenChange={(open) => !open && onProposal(null)}>
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent align="end" className="w-96 text-xs">
        {proposal && (
          <section
            aria-label={tr("Organize by project")}
            className="flex flex-col gap-3"
            onKeyDown={(e) => e.stopPropagation()}
          >
            <p className="text-ink-2">
              {proposal.length
                ? tr(
                    "Blocks proposed from each deck's project. Rename, recolour or merge blocks before applying.",
                  )
                : tr("No deck without a block works on a configured project.")}
            </p>
            {proposal.map((p) => (
              <div key={p.key} data-block={p.color} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <span aria-hidden className="size-2 shrink-0 rounded-full bg-[var(--blk)]" />
                  <input
                    aria-label={tr("Block name {key}", { key: p.key })}
                    className="min-w-0 flex-1 rounded-sm border border-line px-2 py-1"
                    value={p.name}
                    maxLength={40}
                    onChange={(e) => change(p.key, { name: e.target.value })}
                  />
                  {proposal.length > 1 && (
                    <select
                      aria-label={tr("Merge {name} with", { name: p.name })}
                      className="rounded-sm border border-line bg-panel px-1 py-1"
                      value=""
                      onChange={(e) =>
                        e.target.value && onProposal(mergeProposal(proposal, p.key, e.target.value))
                      }
                    >
                      <option value="">{tr("Merge with…")}</option>
                      {proposal
                        .filter((x) => x.key !== p.key)
                        .map((x) => (
                          <option key={x.key} value={x.key}>
                            {x.name}
                          </option>
                        ))}
                    </select>
                  )}
                </div>
                <Swatches value={p.color} onPick={(color) => change(p.key, { color })} />
                <ul
                  className="flex flex-wrap gap-1"
                  aria-label={tr("Decks de {name}", { name: p.name })}
                >
                  {p.decks.map((id) => (
                    <li
                      key={id}
                      className="max-w-40 truncate rounded-sm bg-[var(--hover)] px-1.5 py-0.5 text-ink-2"
                    >
                      {deckLabel(id)}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => onProposal(null)}>
                {tr("Cancel")}
              </button>
              <button type="button" className="btn" disabled={!proposal.length} onClick={apply}>
                {tr("Apply")}
              </button>
            </div>
          </section>
        )}
      </PopoverContent>
    </Popover>
  );
}
