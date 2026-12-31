// Applies the #10691 change to lib/shift-fields.mjs (from main 72561db) and verifies the result.
const fs = require('fs');
const crypto = require('crypto');
const file = process.argv[2] || 'lib/shift-fields.mjs';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const MAIN_SHA = '7361c4e94591e709f75b5ec64f73109bf7cfb4455d45cbea4de6a75c8b6a3bec';
const WANT_SHA = '36dc052c9807bcfa647389310832e4a793039a910c79ba6d48e7621c9ea891a9';
let s = fs.readFileSync(file, 'utf8');
if (sha(s) === WANT_SHA) { console.log('already applied'); process.exit(0); }
if (sha(s) !== MAIN_SHA) { console.error('unexpected base file sha256 ' + sha(s)); process.exit(1); }
const anchor1 = "    || new RegExp(String.raw`(?:${RANGE_12.source}|${RANGE_24.source})\\s*(?:or|/)\\s*$`, 'i').test(before);\n  return first;\n}\n";
const insert1 = "    || new RegExp(String.raw`(?:${RANGE_12.source}|${RANGE_24.source})\\s*(?:or|/)\\s*$`, 'i').test(before);\n  // Several ranges listed together (\"6am-2pm, 2pm-10pm, 10pm-6am\", \"09:00-17:00,\n  // 13:00-21:00\") are different shifts: when they fall in different classes the\n  // job is not first-shift only, so the class cannot come from the first range.\n  // A split shift (\"0700-1100 and 12pm-3pm\") is one shift whose parts all sit\n  // inside the working day, and keeps the class of its earliest start.\n  first.multiClass = !first.choice && found.length > 1 && new Set(found.map((r) => classFromStart(r.sh))).size > 1\n    ? (daySplit(found) ? classFromStart(Math.min(...found.map((r) => r.sh))) : 'rotating')\n    : null;\n  return first;\n}\n\n// Every range starts and ends inside the working day and runs forwards, the\n// shape a split shift takes (\"0700-1100 and 12pm-3pm\").\nconst DAY_SPAN_START = 4 * 60;\nconst DAY_SPAN_END = 18 * 60;\nfunction daySplit(ranges) {\n  return ranges.every((r) => {\n    const [sh, sm] = r.start.split(':').map(Number);\n    const [eh, em] = r.end.split(':').map(Number);\n    const start = sh * 60 + sm;\n    const end = eh * 60 + em;\n    return end > start && start >= DAY_SPAN_START && end <= DAY_SPAN_END;\n  });\n}\n";
if (s.split(anchor1).length !== 2) { console.error('anchor1 not unique: ' + (s.split(anchor1).length - 1)); process.exit(1); }
s = s.replace(anchor1, () => insert1);
const anchor2 = '    out.shift_class = classFromStart(times.sh);\n';
if (s.split(anchor2).length !== 2) { console.error('anchor2 not unique: ' + (s.split(anchor2).length - 1)); process.exit(1); }
s = s.replace(anchor2, () => '    out.shift_class = times.multiClass || classFromStart(times.sh);\n');
if (sha(s) !== WANT_SHA) { console.error('result sha256 mismatch: ' + sha(s)); process.exit(1); }
fs.writeFileSync(file, s);
console.log('patched ' + file + ' ok');
