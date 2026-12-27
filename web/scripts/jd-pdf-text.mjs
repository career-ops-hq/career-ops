// The PDF half of Add job → Paste text → Choose file (#7854), in a process of
// its own. jd-extract.mjs starts it with a capped heap and kills it past a time
// limit, because pdf.js parses on the thread that calls it and a hostile PDF
// could otherwise hold the web server. The PDF arrives on stdin; one JSON line
// goes out on stdout: { ok: true, text } or { ok: false, error }. The parent
// checks that answer again before using it.

import { readPdf } from "../src/lib/jd-extract.mjs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const result = await readPdf(new Uint8Array(Buffer.concat(chunks)));
// Exit once the answer is out: nothing pdf.js left behind keeps this alive.
process.stdout.write(JSON.stringify(result), () => process.exit(0));
