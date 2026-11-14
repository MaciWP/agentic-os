import { z } from "zod";

// Since when a ticket sits in its status: its last move into it, or its creation when the
// changelog records none (`from: "created"`, which the page says). `error`: not read, never
// a zero. `since` is ISO. Zod only, so the web reads the board's `ages` with it too.
export const ColumnAge = z.union([
  z.object({ since: z.string(), from: z.enum(["status", "created"]) }),
  z.object({ error: z.string() }),
]);
export type ColumnAge = z.infer<typeof ColumnAge>;

export const ColumnAges = z.record(z.string(), ColumnAge);
