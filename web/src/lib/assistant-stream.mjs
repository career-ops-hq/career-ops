// Diagnostics never enter the assistant's action-bearing text.
export async function* readAssistantStream(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const event = JSON.parse(line);
        if (terminal || !["text", "notice", "complete"].includes(event.type) || typeof event.text !== "string") throw new Error("Invalid assistant stream");
        if (event.type === "complete") terminal = true;
        yield event;
      }
      if (done) break;
    }
    if (buffer || !terminal) throw new Error("Incomplete assistant stream");
  } finally {
    reader.releaseLock();
  }
}
