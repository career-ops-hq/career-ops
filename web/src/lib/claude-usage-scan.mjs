// Token totals for the web usage meter, from Claude Code's transcripts.
//
// /api/usage sums per-message usage across every project under
// ~/.claude/projects/**/*.jsonl for the rolling 5h and 7d windows. It used to
// re-read every transcript touched in the last week, in full and with
// synchronous fs calls, about once a minute, blocking the server for the whole
// walk. Transcripts are append-only, so this scanner remembers how far it got
// in each file and reads only the bytes added since, with async fs, a chunk at
// a time. A file that looks rewritten rather than appended to (a new inode, a
// shorter file, or the same size with a new mtime) is read again from the
// start.

import fsPromises from "node:fs/promises";
import path from "node:path";
import { claudeUsageTokens } from "./claude-usage.mjs";

const HOUR = 3600 * 1000;
// Read size per call: a first scan of a large transcript is parsed in pieces
// rather than held whole in memory.
const CHUNK_BYTES = 1 << 20;
// Files are told apart by inode, read as a BigInt. On NTFS the file id is
// above 2^53, so as a Number it is rounded: two files created one after the
// other can get the same value, and a file replaced by a larger one looked
// appended to.
const STAT = { bigint: true };

/**
 * @param {object} options
 * @param {string} options.root - The projects directory (~/.claude/projects).
 * @param {() => number} [options.now]
 * @param {typeof fsPromises} [options.fs] - Injected for tests.
 */
export function createUsageScanner({ root, now = Date.now, fs = fsPromises }) {
  /** @type {Map<string, { offset: number, size: number, mtimeNs: bigint, ino: bigint, events: { ts: number, tokens: number }[] }>} */
  const files = new Map();
  let inFlight = null;

  async function* walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) yield* walk(p);
      else if (e.isFile() && e.name.endsWith(".jsonl")) yield p;
    }
  }

  function parseLines(entry, bytes) {
    for (const line of bytes.toString("utf8").split("\n")) {
      if (!line.includes('"usage"')) continue;
      let d;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      const u = d?.message?.usage;
      const ts = d?.timestamp ? Date.parse(d.timestamp) : NaN;
      if (!u || Number.isNaN(ts)) continue;
      // Claude Code writes one API message several times (a line per streamed
      // content block, and again when a session is resumed or forked), each
      // carrying the same message id and requestId. Key it so it is counted once.
      const id = d.message?.id;
      const key = id ? `${id}:${d.requestId ?? ""}` : null;
      entry.events.push({ ts, tokens: claudeUsageTokens(u), key });
    }
  }

  // Read [entry.offset, size) through an open handle, CHUNK_BYTES at a time,
  // and parse every complete line. The offset only moves past the last
  // newline, so a line still being written is read whole on the next scan; a
  // partial line is carried into the next chunk. A newline byte is never inside
  // a UTF-8 sequence, so decoding never splits a character. read() may return
  // fewer bytes than asked: it is called again until the chunk is full or the
  // file ends. Returns how far the file was actually read.
  async function readAppended(handle, entry, size) {
    let pos = entry.offset;
    let carry = Buffer.alloc(0);
    while (pos < size) {
      const want = Math.min(CHUNK_BYTES, size - pos);
      const buf = Buffer.allocUnsafe(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await handle.read(buf, got, want - got, pos + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      if (got === 0) break;
      pos += got;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, got)]) : buf.subarray(0, got);
      const end = data.lastIndexOf(0x0a);
      if (end === -1) {
        carry = data;
      } else {
        // `data` starts at entry.offset: the carry is exactly what is unparsed.
        parseLines(entry, data.subarray(0, end));
        entry.offset += end + 1;
        carry = data.subarray(end + 1);
      }
      if (got < want) break; // the file ended before the size it reported
    }
    return pos;
  }

  async function scan() {
    const t = now();
    const w5 = t - 5 * HOUR;
    const w7 = t - 7 * 24 * HOUR;
    const cutoffMtime = w7 - HOUR;
    const present = new Set();
    for await (const file of walk(root)) {
      let st;
      try {
        st = await fs.stat(file, STAT);
      } catch {
        continue;
      }
      if (Number(st.mtimeMs) < cutoffMtime) continue;
      present.add(file);
      const cached = files.get(file);
      // The path stat only decides whether to look closer: an unchanged file
      // is never opened.
      if (cached && cached.ino === st.ino && cached.size === Number(st.size) && cached.mtimeNs === st.mtimeNs) continue;
      let handle;
      try {
        handle = await fs.open(file, "r");
      } catch {
        continue; // unreadable now; retried on the next scan
      }
      try {
        // What is read is decided from the opened file, not the path stat: the
        // path may have been replaced in between.
        const hs = await handle.stat(STAT);
        const size = Number(hs.size);
        let entry = cached;
        const rewritten = !entry
          || entry.ino !== hs.ino
          || size < entry.offset
          || (size === entry.size && hs.mtimeNs !== entry.mtimeNs);
        if (rewritten) {
          entry = { offset: 0, size: 0, mtimeNs: 0n, ino: hs.ino, events: [] };
          files.set(file, entry);
        }
        // Recorded as read so far, not as the size reported: a file that came
        // up short is still "changed" on the next scan and read on from there.
        entry.size = await readAppended(handle, entry, size);
        entry.mtimeNs = hs.mtimeNs;
      } catch {
        // unreadable now; retried on the next scan
      } finally {
        await handle.close().catch(() => {});
      }
    }
    let t5 = 0;
    let t7 = 0;
    let m5 = 0;
    let m7 = 0;
    // One event per message and window: the copies differ only in how far the
    // streamed usage had got, so keep the largest copy that falls inside the
    // window. Picked per window, so a large copy outside the 5-hour window
    // does not hide a smaller copy inside it.
    const by7 = new Map();
    const by5 = new Map();
    const keep = (map, e) => {
      const prev = map.get(e.key);
      if (!prev || e.tokens > prev.tokens) map.set(e.key, e);
    };
    for (const [file, entry] of files) {
      if (!present.has(file)) {
        files.delete(file); // gone, or untouched for over a week
        continue;
      }
      entry.events = entry.events.filter((e) => e.ts >= w7);
      for (const e of entry.events) {
        if (!e.key) {
          // No id to match copies on: counted as before.
          t7 += e.tokens;
          m7 += 1;
          if (e.ts >= w5) {
            t5 += e.tokens;
            m5 += 1;
          }
          continue;
        }
        keep(by7, e);
        if (e.ts >= w5) keep(by5, e);
      }
    }
    for (const e of by7.values()) {
      t7 += e.tokens;
      m7 += 1;
    }
    for (const e of by5.values()) {
      t5 += e.tokens;
      m5 += 1;
    }
    return { window5h: { tokens: t5, messages: m5 }, window7d: { tokens: t7, messages: m7 }, computedAt: t };
  }

  return {
    /** Current totals. Concurrent callers share one scan. */
    compute() {
      if (!inFlight) inFlight = scan().finally(() => { inFlight = null; });
      return inFlight;
    },
  };
}
