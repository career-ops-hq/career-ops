// tests/inbox-skip-note-separators.test.mjs — Skip and Undo agree with the web
// reader on a row's URL when its note uses ` — `, ` -- ` or both (#9162):
// split at the earliest eligible separator, and read an ASCII `--` note on a
// bare URL cell whether the row is open or checked.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\ninbox-skip note separators — earliest separator, bare URL rows, open fields (#9162)');

const check = (label, cond) => (cond ? pass(label) : fail(label));

const PCO = 'https://p.co/job';

try {
  const { applyInboxSkip, jobUrlFromRest } = await import(pathToFileURL(join(ROOT, 'lib', 'inbox-skip.mjs')).href);

  const mixed = ['## Pending', `- [!] ${PCO} -- Error: login required — paste text`, ''].join('\n');
  const mixedSkip = applyInboxSkip(mixed, PCO, true);
  check('a blocked row with mixed separators splits at the earliest one, and Undo restores it',
    mixedSkip.ok && mixedSkip.matched === 1 && mixedSkip.changed === 1
      && mixedSkip.text === mixed.replace('- [!]', '- [X]')
      && applyInboxSkip(mixedSkip.text, PCO, false).text === mixed);

  const bareAscii = ['## Pending', `- [ ] ${PCO} -- unreadable: timeout`, ''].join('\n');
  const bareAsciiSkip = applyInboxSkip(bareAscii, PCO, true);
  check('a bare open row with an ASCII note skips and undoes with the same URL',
    bareAsciiSkip.ok && bareAsciiSkip.matched === 1
      && bareAsciiSkip.text === bareAscii.replace('- [ ]', '- [x]')
      && applyInboxSkip(bareAsciiSkip.text, PCO, false).text === bareAscii);

  const openField = ['## Pending', `- [ ] ${PCO} | Acme | Engineer | Remote -- US only`, ''].join('\n');
  const openFieldSkip = applyInboxSkip(openField, PCO, true);
  check('an open row keeps an ASCII `--` inside its location and still skips',
    openFieldSkip.ok && openFieldSkip.text === openField.replace('- [ ]', '- [x]')
      && applyInboxSkip(openFieldSkip.text, PCO, false).text === openField);

  check('jobUrlFromRest splits at the earliest note separator',
    jobUrlFromRest(`${PCO} -- Error: login required — paste text | Acme`) === PCO);
} catch (err) {
  fail(`inbox-skip note separator suite threw: ${err?.message ?? err}`);
}
