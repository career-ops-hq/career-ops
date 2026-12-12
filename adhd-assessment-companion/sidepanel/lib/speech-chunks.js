// Sentence chunking for read-aloud.
//
// Chrome's speechSynthesis silently stalls on very long utterances, so the
// side panel speaks one chunk at a time. Chunks are packed from whole
// sentences up to `maxChars`; a single over-long sentence is word-packed.

export function splitSentences(text, maxChars = 240) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const limit = Math.max(40, Math.floor(maxChars) || 240);

  const parts = (clean.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [clean])
    .map((part) => part.trim())
    .filter(Boolean);

  const chunks = [];
  let current = '';

  const flushCurrent = () => {
    if (current) chunks.push(current);
    current = '';
  };

  const packLongPart = (part) => {
    // Returns the trailing partial chunk, which becomes `current` so a
    // following short sentence can still merge into it.
    let buffer = '';
    let lastPiece = '';
    for (const word of part.split(' ')) {
      if (word.length > limit) {
        if (buffer) {
          lastPiece = buffer;
          buffer = '';
        }
        chunks.push(word.slice(0, limit));
        lastPiece = '';
        continue;
      }
      if (buffer && buffer.length + 1 + word.length > limit) {
        lastPiece = buffer;
        chunks.push(buffer);
        buffer = word;
      } else {
        buffer = buffer ? `${buffer} ${word}` : word;
      }
    }
    if (buffer) lastPiece = buffer;
    return lastPiece;
  };

  for (const part of parts) {
    if (part.length > limit) {
      flushCurrent();
      current = packLongPart(part);
    } else if (current && current.length + 1 + part.length > limit) {
      flushCurrent();
      current = part;
    } else {
      current = current ? `${current} ${part}` : part;
    }
  }
  flushCurrent();
  return chunks.map((chunk) => chunk.trim()).filter(Boolean);
}
