// The Preparation page's saved progress, kept on the server and edited here.
// Changes are functions over the progress, not finished copies of it: when
// another tab saved first, the route answers 409 with the newer progress and
// the same changes are applied on top of that. No Node imports: this runs in
// the browser, and in a test with a stand-in for fetch.

import { normalizeProgress } from "./prep.mjs";

const PATH = "/api/prep-progress";
// Each retry starts from the version just received, so a second conflict needs
// another save in the same few milliseconds.
const MAX_TRIES = 5;
const NOT_SAVED = "Could not save your progress.";

/**
 * @typedef {{ ticks: Record<string, boolean>, tasks: Record<string, { id: string, text: string, done: boolean }[]> }} Progress
 * @typedef {(p: Progress) => Progress} Change
 */

/**
 * A change to one company's task list. `edit` gets the list as it is when the
 * change is applied, so a task added in another tab since stays in it.
 * @param {string} company
 * @param {(list: Progress["tasks"][string]) => Progress["tasks"][string]} edit
 * @returns {Change}
 */
export const editTasks = (company, edit) => (p) => {
  const list = Object.hasOwn(p.tasks, company) ? p.tasks[company] : null;
  return { ...p, tasks: { ...p.tasks, [company]: edit(Array.isArray(list) ? list : []) } };
};

/**
 * @param {{ fetcher?: (url: string, init?: RequestInit) => Promise<Response>, onChange: (view: Progress) => void, onSave?: (error: string) => void }} options
 *   onChange receives what the page should display: the server's progress with
 *   every change that is not saved yet applied to it. onSave receives "" after
 *   each save, or why it failed.
 */
export function createPrepProgress({ fetcher = (url, init) => fetch(url, init), onChange, onSave = () => {} }) {
  /** @type {Progress} the last progress the server confirmed */
  let base = { ticks: {}, tasks: {} };
  /** @type {string | undefined} */
  let revision;
  let loaded = false;
  /** @type {Change[]} changes the server has not confirmed */
  let unsaved = [];
  let chain = Promise.resolve(true);

  const apply = (/** @type {Change[]} */ changes) => changes.reduce((p, change) => change(p), base);
  const show = () => onChange(apply(unsaved));
  const receive = (/** @type {any} */ d) => {
    base = { ticks: d.ticks ?? {}, tasks: d.tasks ?? {} };
    revision = d.revision;
  };

  /** Save every unsaved change. Returns "" or the error to show. */
  async function save() {
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const sent = unsaved;
      if (!sent.length) return ""; // an earlier save in the queue already carried this change
      const next = apply(sent);
      const res = await fetcher(PATH, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...next, revision }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        // A reply that can't be read leaves the older revision in place. The next
        // save is then refused once and picks up the current progress.
        if (d.ticks) receive(d);
        else base = normalizeProgress(next); // what the route keeps of it
        unsaved = unsaved.filter((change) => !sent.includes(change));
        show(); // a change dropped while this save carried it is on disk now
        return "";
      }
      if (res.status !== 409 || !d.ticks) return d.error || NOT_SAVED;
      receive(d);
      show();
    }
    return NOT_SAVED;
  }

  return {
    /** Read the saved progress. Rejects with the route's message when it can't be read; nothing is saved until it can. */
    async load() {
      const res = await fetcher(PATH);
      const d = await res.json().catch(() => ({}));
      // Without `ticks` the reply was cut off. Taking it for an empty checklist would erase the saved one.
      if (!res.ok || !d.ticks) throw new Error(d.error || "Could not read your saved progress.");
      if (loaded) return; // React's development mode loads twice; a late second answer may be out of date
      receive(d);
      loaded = true;
      show();
    },
    /**
     * Show a change at once and save it. Saves run one after another. Resolves
     * true once the server has accepted it, false when it could not be saved;
     * it then stays on screen and goes out with the next save, unless dropped.
     * @param {Change} change
     * @returns {Promise<boolean>}
     */
    mutate(change) {
      if (!loaded) return Promise.resolve(false);
      unsaved = [...unsaved, change];
      show();
      chain = chain.then(async () => {
        const error = await save().catch(() => NOT_SAVED);
        onSave(error);
        // A save before this one may have carried the change already. A newer
        // change that then fails is reported above, not as this one's failure.
        return !error || !unsaved.includes(change);
      });
      return chain;
    },
    /**
     * Take back a change that could not be saved. Other changes that were sent
     * with it were refused with it, so they are saved now. The reason for the
     * refusal stays on screen unless this save fails too.
     * @param {Change} change
     */
    drop(change) {
      unsaved = unsaved.filter((c) => c !== change);
      show();
      if (!unsaved.length) return;
      chain = chain.then(async () => {
        const error = await save().catch(() => NOT_SAVED);
        if (error) onSave(error);
        return !error;
      });
    },
  };
}
