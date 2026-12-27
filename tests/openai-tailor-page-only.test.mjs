// openai-tailor asks for raw HTML and saved whatever came back, minus a code fence at
// the very start and end. "Here is your tailored CV:" in front of the page became the
// first line of the CV, and a refusal was saved as a CV. Drives the real script with
// a stubbed fetch.
// Run: node --test tests/openai-tailor-page-only.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PAGE = '<!DOCTYPE html>\n<html lang="en">\n<head><title>Test Candidate</title></head>\n<body>\n<h1>Test Candidate</h1>\n</body>\n</html>';

/** Tailor one CV from a canned reply, in a data root of its own. */
function tailor(content) {
  const dir = mkdtempSync(join(tmpdir(), 'co-tailor-page-'));
  try {
    mkdirSync(join(dir, 'config'));
    writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n\nWrites Go services.\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
    writeFileSync(join(dir, 'jd.txt'), 'Acme needs a backend engineer.');
    writeFileSync(join(dir, 'report.md'), '# Acme: Backend Engineer\n');
    writeFileSync(join(dir, 'reply.json'), JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `import { readFileSync } from 'node:fs';
      const reply = readFileSync(new URL('reply.json', import.meta.url), 'utf8');
      globalThis.fetch = async () => new Response(reply);\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(CAREER_OPS_|OPENAI_|PRIVACY_|DOTENV_|NODE_OPTIONS$)/i.test(key)));
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'openai-tailor.mjs'),
      '--url', 'http://localhost:1234/v1', '--model', 'test-model', '--jd', join(dir, 'jd.txt'), '--report', join(dir, 'report.md')],
    { cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...env, CAREER_OPS_ROOT: dir } });
    const output = join(dir, 'output');
    const saved = existsSync(output) ? readdirSync(output).map((f) => readFileSync(join(output, f), 'utf8')) : [];
    return { status: run.status, out: run.stdout + run.stderr, saved };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const bare = PAGE.replace('<!DOCTYPE html>\n', '');
const commented = PAGE.replace('\n<html', '\n<!-- CV template -->\n<!-- tailored > for Acme -->\n<html');
// The page names its own tags where a browser reads no tag.
const named = PAGE.replace('<html lang="en">', '<html lang="en" data-note="</html>">')
  .replace('<title>Test Candidate</title>', `<title>Test </html> Candidate</title><meta content='</html>'><style>/* </html> */</style><!-- <body> -->`)
  .replace('<h1>', '<!-- </html> --><h1>');
// Inside a style only its own end tag ends it, and a comment can hold another "<!--".
const nested = PAGE.replace('</head>', '<style>h1::after { content: "<style <html><body></html>" }</style><!-- <!-- <body></html> --></head>');
// A comment and a script can name the doctype without starting a page.
const doctypeNamed = PAGE.replace('</head>', '<!-- <!DOCTYPE html> --><style>/* <!DOCTYPE html> */</style></head>')
  .replace('</body>', '<script>document.write("<!DOCTYPE html>")</script></body>');
// Closed comments, scripts and styles can quote a whole page.
const quoted = PAGE.replace('</head>', '<!-- <!DOCTYPE html><html> --><style>/* <!DOCTYPE html><html><body> */</style></head>')
  .replace('</body>', '<script>const old = "<!DOCTYPE html><html><body>CV</body></html>";</script><textarea><!DOCTYPE html><html></textarea></body>');
// The names of its elements only start like the one that quotes it.
const lookalike = PAGE.replace('</body>', '<script>const old = "<!DOCTYPE html><html><body><scripture>CV</scripture><script-x></script-x></body></html>";</script></body>');
const commentQuoted = PAGE.replace('</body>', '<script>const old = "<!DOCTYPE html><html><!-- <script> --><body>CV</body></html>";</script></body>');
const twice = PAGE.replace('\n<html', '\n<!-- outer <!-- inner --><!-- <!DOCTYPE html><html> --!> <!-->\n<html');
// A backtick is text to a browser, so the comment and the attribute behind one still count.
const tickComment = PAGE.replace('<h1>', '`<!-- </html> --><h1>');
const tickAttribute = PAGE.replace('<h1>', '`<h1 title="</html>">');
const tickEnd = (page) => page.replace('\n</html>', '`</html>');
const closingMention = PAGE.replace('</body>', '<p>The tag is `</html>`.</p></body>');
for (const [name, reply, page = PAGE] of [
  ['the page alone', PAGE],
  ['a fenced page', `\`\`\`html\n${PAGE}\n\`\`\``],
  ['a page without a doctype', bare, bare],
  ['a page in capitals', PAGE.toUpperCase(), PAGE.toUpperCase()],
  ['comments between the doctype and the page', commented, commented],
  ['a page that names its tags in a comment, an attribute, a style and the title', named, named],
  ['the same, with a sentence in front that leaves a comment and a title open', `I kept the <title> and a <!-- marker.\n${named}`, named],
  ['a page with the start of a style or a comment inside another one', nested, nested],
  ['the same, with a sentence in front that names the page and a style', `The <html> has one <style> block.\n${nested}`, nested],
  ['a page that names <html> in its text', PAGE.replace('Test Candidate</h1>', 'Writes <html> by hand</h1>'), PAGE.replace('Test Candidate</h1>', 'Writes <html> by hand</h1>')],
  ['a sentence in front of the page', `Here is your tailored CV:\n\n${PAGE}`],
  ['a sentence in front of a fenced page', `Here is your tailored CV:\n\n\`\`\`html\n${PAGE}\n\`\`\``],
  ['notes behind a fenced page', `\`\`\`html\n${PAGE}\n\`\`\`\n\n**Changes:** I left out the 2021 gap.`],
  ['notes that name the tags', `It starts with \`<!DOCTYPE html>\`, then \`<html>\`, and ends with \`</html>\`.\n${PAGE}\nI closed \`</html>\`.`],
  ['a page that names the doctype in a comment, a style and a script', doctypeNamed, doctypeNamed],
  ['a page in single backticks, with its doctype', `\`${PAGE}\``],
  ['the same, with a comment behind the doctype', `\`${commented}\``, commented],
  ['the same, with a "<!--" inside that comment', `\`${twice}\``, twice],
  ['the same, with a sentence in front that leaves a comment open', `I kept the <!-- marker.\n\`${twice}\``, twice],
  ['a page that quotes another page in a comment, a style, a script and a textarea', quoted, quoted],
  ['a page whose script quotes one with a <scripture> element', lookalike, lookalike],
  ['a page whose script quotes one that names <script> in a comment', commentQuoted, commentQuoted],
  ['a backticked closing-tag mention in the page', closingMention, closingMention],
  ['a page with a backtick before a comment that names </html>', tickComment, tickComment],
  ['a page with a backtick before a tag that names </html> in an attribute', tickAttribute, tickAttribute],
  ['a broken start before the page', `<!DOCTYPE html>\n<html>\n<head>\nLet me start again.\n${PAGE}`],
]) {
  test(`saves only the page: ${name}`, () => {
    const { status, out, saved } = tailor(reply);
    assert.equal(status, 0, out);
    assert.deepEqual(saved, [page]);
  });
}

for (const [tag, content] of [
  ['script', 'const tag = "</html>";'],
  ['style', 'h1::after { content: "</html>" }'],
  ['textarea', '</html>'],
  ['title', '</html>'],
]) {
  test(`saves the whole page with a backtick before <${tag}>`, () => {
    const page = `<!DOCTYPE html><html><body>\`<${tag}>${content}</${tag}><h1>CV</h1></body></html>`;
    const { status, out, saved } = tailor(page);
    assert.equal(status, 0, out);
    assert.deepEqual(saved, [page]);
  });
}

for (const [name, reply] of [
  ['a refusal', "I'm sorry, but I can't write this CV without more details."],
  ['Markdown', '# Test Candidate\n\nWrites Go services.'],
  ['a page that stops before its end', PAGE.slice(0, PAGE.indexOf('</body>'))],
  ['a page whose end is only in a comment', PAGE.replace('</body>\n</html>', '<!-- </body></html> -->')],
  ['a page with a backtick before both the script opener and the page closer',
    '<!DOCTYPE html><html><body>`<script>const tag="</html>";</script><h1>CV</h1></body>`</html>'],
  ['a page with a backtick before both a comment and the page closer', tickEnd(tickComment)],
  ['a page with a backtick before both an attribute and the page closer', tickEnd(tickAttribute)],
  ['a page that names "<!--" in backticks, which opens a comment', PAGE.replace('Test Candidate</h1>', 'Writes `<!--` by hand</h1>')],
  ['a page without a body', '<!DOCTYPE html>\n<html><head><title>CV</title></head></html>'],
  ['two pages', `${PAGE}\n\nA shorter version:\n\n${PAGE}`],
  ['a page with the first tag of a second one behind it', `${PAGE}\n<html>`],
  ['a page with an unfinished second one behind it', `${PAGE}\n${PAGE.slice(0, PAGE.indexOf('<body>'))}`],
  ['a page that names </html> in its text', PAGE.replace('Test Candidate</h1>', 'Closes </html> by hand</h1>')],
  ['a page whose style never ends', PAGE.replace('</head>', '<style>h1 { color: red }</head>')],
  ['a broken start that leaves a style open', `<!DOCTYPE html>\n<html>\n<head>\n<style>h1 {\nLet me start again.\n${nested}`],
  ['a broken start that leaves a comment open', `<!DOCTYPE html>\n<html>\n<head>\n<!-- CV\nLet me start again.\n${commented}`],
  ['a broken start that leaves a script open', `<!DOCTYPE html>\n<html>\n<head>\n<script>const a =\nLet me start again.\n${quoted}`],
  ['a broken start that leaves a comment open before a page that quotes one', `<!DOCTYPE html>\n<html>\n<head>\n<!-- CV\nLet me start again.\n${quoted}`],
  // The open element ends at an end tag that the page behind it only names.
  ['an open script before a page with </script> in a comment', `<html><script>broken\n${PAGE.replace('</head>', '<scripture></scripture><!-- </script> --></head>')}`],
  ['an open style before a page with </style> in an attribute', `<html>\n<body>\n<style>h1 {\n${PAGE.replace('<h1>', '<h1 title="</style>">')}`],
  ['an open comment before a page with "-->" in a script', `<html><!-- CV\n${PAGE.replace('</head>', '<script>const end = "-->";</script></head>')}`],
  ['a page inside an unfinished one', PAGE.slice(0, PAGE.indexOf('</body>')) + PAGE],
]) {
  test(`saves nothing: ${name}`, () => {
    const { status, out, saved } = tailor(reply);
    assert.equal(status, 1, out);
    assert.deepEqual(saved, []);
    assert.match(out, /Nothing was saved/);
  });
}
