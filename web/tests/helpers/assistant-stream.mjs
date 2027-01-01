export const assistantReply = text => JSON.stringify({ type: "text", text }) + "\n" + JSON.stringify({ type: "complete", text: "", failed: false }) + "\n";

export function assistantResponse(res) {
  return {
    write(text) { return res.write(JSON.stringify({ type: "text", text }) + "\n"); },
    end(text) {
      if (text) this.write(text);
      res.end(JSON.stringify({ type: "complete", text: "", failed: false }) + "\n");
    },
  };
}
