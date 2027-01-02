"use client";

// What an editor says about text typed on an earlier visit and never saved.

/** The text is back in the editor. */
export function PutBackNote({ busy, onDiscard }: { busy: boolean; onDiscard: () => void }) {
  return (
    <p role="status" className="mt-2 rounded-lg border border-border bg-surface/40 px-3 py-2 text-xs text-muted">
      These changes aren&apos;t saved yet. They are back from when you left this page.{" "}
      <button type="button" disabled={busy} onClick={onDiscard} className="underline disabled:opacity-60">
        Discard these changes
      </button>
    </p>
  );
}

/** The saved version has changed since, so the text stands beside the editor and not in it. */
export function LeftText({ text, onDiscard }: { text: string; onDiscard: () => void }) {
  return (
    <div className="mt-2 rounded-lg border border-border bg-surface/40 px-3 py-2 text-xs text-muted">
      <p role="status">
        You left this page with changes that weren&apos;t saved. They were not put back, because the saved version has
        changed since. Copy what you still need from here:
      </p>
      <textarea
        readOnly
        aria-label="Your unsaved text"
        value={text}
        rows={5}
        className="mt-2 w-full resize-y rounded-md border border-border bg-transparent px-2 py-1 font-mono text-xs"
      />
      <button type="button" onClick={onDiscard} className="underline">
        Throw this text away
      </button>
    </div>
  );
}
