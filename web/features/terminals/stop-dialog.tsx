import { t as tr } from "../../i18n.ts";
import { Modal } from "../../ui.tsx";

// One question before stopping a terminal. Where a stopped terminal is worth keeping (the
// Monitor's rows) it offers stop only or close for good; with `keep` false (the Deck's ■) it only
// confirms the close, so two clicks end the terminal and take its tile away. The caller decides
// what each choice runs; the dialog only asks. Mount it only while open, like every Modal.
// `asleep`: a hibernated terminal, where nothing runs, so it only asks to close.
export function StopDialog({
  name,
  keep = true,
  asleep = false,
  onChoose,
  onClose,
}: {
  name: string;
  keep?: boolean;
  asleep?: boolean;
  onChoose: (mode: "stop" | "stop-close") => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title={asleep ? tr("Close {name}", { name }) : tr("Stop {name}", { name })}
      onClose={onClose}
    >
      <div className="space-y-3 px-4 py-3 text-[12px]">
        <p>
          {asleep
            ? tr("It is hibernated: the terminal closes and does not wake again.")
            : keep
              ? tr("The process stops. Keep the terminal, or close it for good?")
              : tr("The process stops and the terminal closes.")}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            {tr("Cancel")}
          </button>
          {keep && !asleep && (
            <button type="button" className="btn" data-autofocus onClick={() => onChoose("stop")}>
              {tr("Stop only")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-danger"
            data-autofocus={keep && !asleep ? undefined : true}
            onClick={() => onChoose("stop-close")}
          >
            {asleep ? tr("Close terminal") : tr("Stop and close")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
