// A route that reads fields off its body needs a JSON object. `null`, arrays
// and scalars parse fine but throw on the first property read, which surfaced
// as a 500 instead of the route's own 400.
//
// The bytes are counted as they arrive and the read gives up past `maxBytes`,
// so an oversized request is never buffered in full. The default fits every
// small settings or action body; a route whose body is legitimately larger (a
// whole CV, template, conversation or pasted export) passes its own cap.
export const DEFAULT_MAX_JSON_BYTES = 1024 * 1024;

export async function readJsonObject<T extends object = Record<string, unknown>>(
  req: Request,
  opts: { maxBytes?: number } = {},
): Promise<T | null> {
  let value: unknown;
  try {
    const text = await readTextUpTo(req, opts.maxBytes ?? DEFAULT_MAX_JSON_BYTES);
    if (text === null) return null;
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as T) : null;
}

async function readTextUpTo(req: Request, maxBytes: number): Promise<string | null> {
  const bytes = await readBytesUpTo(req, maxBytes);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

// The body's bytes, counted as they arrive: past `maxBytes` the stream is
// cancelled and the answer is null, so an oversized body is never held in full.
export async function readBytesUpTo(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return all;
}
