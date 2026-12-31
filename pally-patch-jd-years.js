const fs = require('fs');
const leaf = 'jd-years.mjs';
const before = fs.readFileSync(leaf, 'utf8');
const oldText = [
  '    // "and" joins a range only after "between"; otherwise "3 and 5 years" is two bars.',
  "    if (b && joiner?.toLowerCase() === 'and' && !between) {",
  '      pending.push({ at: at + whole.length - (unit.length), end: at + whole.length, floor: toNumber(b), ceiling: null, unit, order: 0 });',
  '      continue;',
  '    }',
].join('\n');
const newText = [
  '    // "and" joins a range only after "between"; otherwise "3 and 5 years" is two bars.',
  "    if (b && joiner?.toLowerCase() === 'and' && !between) {",
  '      pending.push({ at, end: at + whole.length, floor: toNumber(a), ceiling: null, unit, order: 0 });',
  '      pending.push({ at: at + whole.length - (unit.length), end: at + whole.length, floor: toNumber(b), ceiling: null, unit, order: 0 });',
  '      continue;',
  '    }',
].join('\n');
const parts = before.split(oldText);
if (parts.length !== 2) {
  console.error('expected exactly one match for the old snippet, got', parts.length - 1);
  process.exit(1);
}
fs.writeFileSync(leaf, parts[0] + newText + parts[1]);
console.log('patched jd-years.mjs');
