import type { Context } from "hono";
import { z } from "zod";
import { LOCAL_MODEL } from "../../../shared/harness-capabilities.ts";
import { FILE_CHUNK, FILE_REQUEST_LIMIT, MAX_FILE_BYTES } from "../../../shared/terminals.ts";
import type { AttachmentStore } from "../attachments/store.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { inputRefusal } from "./paste-image.ts";

// Check the actual stream on both hops, even when a client omits or understates its length.
export async function boundedFileBody(req: Request) {
  if (Number(req.headers.get("content-length")) > FILE_REQUEST_LIMIT) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > FILE_REQUEST_LIMIT) {
          void reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  return Buffer.concat(chunks, total);
}

// A piece goes as raw bytes, its place in the query: base64 inside JSON cost the hub about three
// copies of every piece, which its heap kept (data/evidence/ux/2026-12-17/equipo/load-C.md).
const Piece = z.strictObject({
  upload: z.uuidv4(),
  offset: z.coerce.number().pipe(z.int().min(0).max(MAX_FILE_BYTES)),
});
const Upload = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("start"),
    startedAt: z.iso.datetime(),
    size: z.int().nonnegative(),
    name: z.string().min(1).max(255),
  }),
  z.strictObject({ op: z.literal("cancel"), upload: z.uuidv4() }),
]);

export function attachmentRefusal(
  t: TerminalInfo | undefined,
  startedAt: string,
  checkPrompt = true,
) {
  if (!t || inputRefusal(t) || t.startedAt !== startedAt) return "file_stale";
  // ponytail: staging waits for a verified private destination inside this sandbox.
  if (t.harness === "claude" && t.model === LOCAL_MODEL && !t.unsandboxed) return "file_sandbox";
  if (checkPrompt && (t.agent?.asks || t.agent?.permits?.length)) return "file_prompt";
  return null;
}

export async function uploadFile(
  c: Context,
  id: string,
  terminals: Pick<Terminals, "get">,
  store: AttachmentStore,
) {
  const bytes = await boundedFileBody(c.req.raw);
  if (!bytes) return c.json({ error: "file_large" }, 413);
  if (c.req.header("content-type")?.toLowerCase() === "application/octet-stream") {
    const piece = Piece.safeParse(c.req.query());
    if (!piece.success || !bytes.length || bytes.length > FILE_CHUNK)
      return c.json({ error: "file_invalid" }, 400);
    // A FileProblem answers through SERVER_ERRORS (server/app-errors.ts).
    return c.json(await store.append(id, piece.data.upload, piece.data.offset, bytes));
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString());
  } catch {
    return c.json({ error: "file_invalid" }, 400);
  }
  const body = Upload.safeParse(value);
  if (!body.success) return c.json({ error: "file_invalid" }, 400);
  const op = body.data;
  if (op.op === "start") {
    if (op.size > MAX_FILE_BYTES) return c.json({ error: "file_large" }, 413);
    const refusal = attachmentRefusal(await terminals.get(id), op.startedAt, false);
    if (refusal) return c.json({ error: refusal }, 409);
  }
  if (op.op === "start") return c.json(await store.start(id, op.name, op.size));
  await store.cancel(id, op.upload);
  return c.json({ cancelled: true });
}
