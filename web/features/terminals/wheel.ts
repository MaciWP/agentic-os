// Wheel scrolling inside a program that asked for wheel events (Claude does): xterm sends one
// report per wheel event once a whole row has built up, and the program moves its lines per
// report, so the text stood still and then jumped. Here every row of travel is one report and the
// reports leave a few per frame, so the text follows the finger and a mouse notch glides.

// The rows a wheel event travels, plus the fraction carried to the next one. A pixel delta is
// the finger's travel, so one row of the screen is one row of text.
export function wheelRows(
  carry: number,
  deltaY: number,
  deltaMode: number,
  cellPx: number,
  rows: number,
): { rows: number; carry: number } {
  const lines =
    deltaMode === 1 ? deltaY : deltaMode === 2 ? deltaY * rows : deltaY / Math.max(1, cellPx);
  // A turn of direction starts from nothing: the fraction built up the other way is dropped.
  const total = (Math.sign(lines) === Math.sign(carry) ? carry : 0) + lines;
  // `|| 0`: a fraction under one row up truncates to -0.
  const whole = Math.trunc(total) || 0;
  return { rows: whole, carry: total - whole };
}

// How many reports leave on a frame: a third of what waits, at least one, so a long fling eases
// out instead of landing in one frame.
export const reportsThisFrame = (pending: number) =>
  Math.min(Math.abs(pending), Math.max(1, Math.ceil(Math.abs(pending) / 3)));

// One wheel report at a 1-based cell: SGR (`ESC[<64;col;rowM` up, 65 down), or the legacy
// encoding when the program did not ask for SGR, which cannot name a cell past 223 (none then,
// as xterm does).
export function wheelReport(up: boolean, col: number, row: number, sgr: boolean): string {
  const button = up ? 64 : 65;
  if (!sgr && (col > 223 || row > 223)) return "";
  if (sgr) return `\x1b[<${button};${col};${row}M`;
  const at = (n: number) => String.fromCharCode(32 + n);
  return `\x1b[M${at(button)}${at(col)}${at(row)}`;
}
