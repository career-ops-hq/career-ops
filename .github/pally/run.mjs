import fs from "node:fs";
import path from "node:path";

const [mode, task] = process.argv.slice(2);
const BT = String.fromCharCode(96);
const fail = (message) => { console.error("FAIL: " + message); process.exit(1); };
const read = (file) => fs.readFileSync(file, "utf8");
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const replaceOnce = (text, from, to, label) => {
  const first = text.indexOf(from);
  if (first === -1) fail("missing snippet: " + label);
  if (text.indexOf(from, first + from.length) !== -1) fail("ambiguous snippet: " + label);
  return text.slice(0, first) + to + text.slice(first + from.length);
};

const TITLE_KEY = 'Title syntax: word:agent matches the whole word only, so "Agentforce" does not match; stem:agent matches words that start with it, so "Agentforce" does; engineer + platform requires every term in the title. Two- or three-letter words such as coo match as a whole word; accents are ignored.';
const EXCLUDE_KEY = 'Exclude syntax: word:intern matches the whole word only; alert unless manager | director drops "alert" unless one of the other words is in the title.';
const EXACT_KEY = 'exact:remote matches the whole location only, not a location that contains it.';

const TEST_10739 = `import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(root, p), "utf8");
const builder = read("src/components/explore/filter-builder.tsx");

test("title boxes explain word:, stem:, +, unless, short words and accents", () => {
  assert.match(builder, /word:agent/);
  assert.match(builder, /stem:agent/);
  assert.match(builder, /engineer \\+ platform/);
  assert.match(builder, /alert unless manager \\| director/);
  assert.match(builder, /Two- or three-letter words such as coo match as a whole word/);
  assert.match(builder, /accents are ignored/);
});

test("location boxes explain exact: and quoted entries with commas", () => {
  assert.match(builder, /exact:remote matches the whole location only/);
  assert.match(builder, /Portland, OR/);
});

test("Explore and the scheduled scan form both render FilterBuilder", () => {
  assert.match(read("src/components/explore/explorer-view.tsx"), /<FilterBuilder\\b/);
  assert.match(read("src/components/scheduled-scans/create-job-modal.tsx"), /<FilterBuilder\\b/);
  assert.match(read("src/components/scheduled-scans/edit-job-modal.tsx"), /<FilterBuilder\\b/);
});
`;

const TEST_10741 = `import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shared = readFileSync(join(root, "modes/_shared.md"), "utf8");
const start = shared.indexOf("### Agency confirmation handoff");
assert.ok(start >= 0, "agency confirmation handoff section exists");
const next = shared.indexOf("\\n### ", start + 1);
const section = shared.slice(start, next === -1 ? shared.length : next);
const tick = String.fromCharCode(96);

test("agency confirmation offers skip", () => {
  assert.match(section, /Offer "skip" as an answer/);
  assert.match(section, /only an explicit "skip" closes the posting/i);
});

test("skip writes a SKIP row with the unconfirmed-agency note and no agency name", () => {
  assert.ok(section.includes("status " + tick + "SKIP" + tick));
  assert.ok(section.includes("note " + tick + "agency was not confirmed" + tick));
  assert.match(section, /no agency name is written/i);
  assert.match(section, /no report or CV is written/i);
});

test("no answer leaves the posting pending", () => {
  assert.match(section, /No answer, silence or ambiguity leaves the posting pending and writes nothing/);
});
`;

if (task === "10739") {
  const testFile = "web/tests/lib/filter-syntax-help.test.mjs";
  if (mode === "tests") { write(testFile, TEST_10739); process.exit(0); }
  if (mode === "apply") {
    const file = "web/src/components/explore/filter-builder.tsx";
    let src = read(file);
    src = replaceOnce(src, 'const QUOTE_HINT_MORE = "explore-quote-hint-more";', 'const QUOTE_HINT_MORE = "explore-quote-hint-more";\nconst TITLE_HINT_ROLES = "explore-title-hint-roles";\nconst TITLE_HINT_EXCLUDE = "explore-title-hint-exclude";', "hint ids");
    const qStart = src.indexOf("function QuoteHint({ id }: { id: string }) {");
    if (qStart === -1) fail("QuoteHint start");
    const qEnd = src.indexOf("</p>;", qStart);
    if (qEnd === -1) fail("QuoteHint end");
    src = src.slice(0, qEnd) + '{" "}{t("' + EXACT_KEY + '")}' + src.slice(qEnd);
    const labelAt = src.indexOf("function Label({ children, hint }");
    if (labelAt === -1) fail("Label start");
    src = src.slice(0, labelAt) + 'function TitleHint({ id, children }: { id: string; children: React.ReactNode }) {\n  return <p id={id} className="mt-1 text-[11px] text-faint">{children}</p>;\n}\n\n' + src.slice(labelAt);
    const rolesLine = '        <KeywordField ariaLabel={t("Roles to find")} values={filters.positive} tone="inc" placeholder={t("AI platform, ML infrastructure, staff engineer…")} onChange={(v) => set({ positive: v })} />';
    const rolesNew = '        <KeywordField ariaLabel={t("Roles to find")} describedBy={TITLE_HINT_ROLES} values={filters.positive} tone="inc" placeholder={t("AI platform, ML infrastructure, staff engineer…")} onChange={(v) => set({ positive: v })} />\n        <TitleHint id={TITLE_HINT_ROLES}>\n          {t(\'' + TITLE_KEY + '\')}\n        </TitleHint>';
    src = replaceOnce(src, rolesLine, rolesNew, "roles field");
    const excludeLine = '        <KeywordField ariaLabel={t("Exclude")} values={filters.negative} tone="exc" placeholder={t("manager, sales, contract…")} onChange={(v) => set({ negative: v })} />';
    const excludeNew = '        <KeywordField ariaLabel={t("Exclude")} describedBy={TITLE_HINT_EXCLUDE} values={filters.negative} tone="exc" placeholder={t("manager, sales, contract…")} onChange={(v) => set({ negative: v })} />\n        <TitleHint id={TITLE_HINT_EXCLUDE}>\n          {t(\'' + EXCLUDE_KEY + '\')}\n        </TitleHint>';
    src = replaceOnce(src, excludeLine, excludeNew, "exclude field");
    write(file, src);

    const nbFile = "web/src/lib/i18n/nb.mjs";
    let nb = read(nbFile);
    if (!nb.includes(JSON.stringify(TITLE_KEY))) {
      const marker = 'export const NB_MESSAGES = /** @type {const} */ ({';
      if (!nb.includes(marker)) fail("nb marker");
      const entries = {
        [TITLE_KEY]: 'Syntaks: word:agent matcher bare hele ordet, så "Agentforce" ikke matcher; stem:agent matcher ord som begynner med det, så "Agentforce" matcher; engineer + platform krever at alle leddene står i tittelen. Ord på to eller tre bokstaver, som coo, matcher som hele ord; aksenter ignoreres.',
        [EXCLUDE_KEY]: 'Ekskluder-syntaks: word:intern matcher bare hele ordet; alert unless manager | director fjerner "alert" med mindre et av de andre ordene står i tittelen.',
        [EXACT_KEY]: 'exact:remote matcher bare hele stedet, ikke et sted som inneholder det.',
      };
      const lines = Object.entries(entries).map(([k, v]) => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(v) + ',').join('\n');
      nb = nb.replace(marker, marker + '\n' + lines);
      write(nbFile, nb);
    }
    process.exit(0);
  }
}

if (task === "10741") {
  const testFile = "tests/agency-confirmation-skip.test.mjs";
  if (mode === "tests") { write(testFile, TEST_10741); process.exit(0); }
  if (mode === "apply") {
    const file = "modes/_shared.md";
    let src = read(file);
    const oldInteractive = '- **Interactive session:** ask which agency this posting came through. Wait for an explicit answer for this URL (or local JD reference). If the user cannot identify it or declines, leave it pending; do not invent a Via value. A direct-employer correction resolves the gate only when the user explicitly says this posting is direct.';
    const newInteractive = '- **Interactive session:** ask which agency this posting came through. Wait for an explicit answer for this URL (or local JD reference). Offer "skip" as an answer alongside naming the agency or saying the employer is hiring directly. If the user cannot identify it or declines without saying "skip", leave it pending; do not invent a Via value. A direct-employer correction resolves the gate only when the user explicitly says this posting is direct.\n- **Skipping an unconfirmed agency:** only an explicit "skip" closes the posting. Write the tracker row with status ' + BT + 'SKIP' + BT + ', note ' + BT + 'agency was not confirmed' + BT + ', and no Via value (no agency name is written); no report or CV is written. No answer, silence or ambiguity leaves the posting pending and writes nothing.';
    src = replaceOnce(src, oldInteractive, newInteractive, "agency interactive rule");
    const oldParent = "Release any unused report-number reservation. Resume only after the user's explicit answer, passing that answer and its exact posting identity to a fresh single-pass worker or handling the posting interactively.";
    const newParent = oldParent + ' An explicit "skip" is an answer: write the ' + BT + 'SKIP' + BT + ' tracker row with note ' + BT + 'agency was not confirmed' + BT + ' and no Via value, and do not dispatch evaluation.';
    src = replaceOnce(src, oldParent, newParent, "agency parent rule");
    write(file, src);
    process.exit(0);
  }
}

fail("unknown task or mode: " + task + " " + mode);
