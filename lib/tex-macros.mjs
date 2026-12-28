// Asking a LaTeX source whether it DEFINES or CALLS a command, the way TeX
// reads it.
//
// A command name turns up in a .tex in more than one shape, and only one of
// them makes the command exist: `\newcommand{\resumeAwardHeading}...`,
// `\providecommand\resumeAwardHeading...`, the xparse `\NewDocumentCommand`
// forms, the TeX primitives (`\def`, `\gdef`, `\let`) — while a comment
// (`% \resumeAwardHeading is unavailable here`), an ordinary use
// (`\resumeAwardHeading{...}`), a line break followed by the word
// (`\\newcommand`), a definition inside `\iffalse … \fi` and a definition
// nested inside another macro's body define nothing at all.
//
// Checking for the bare name with String#includes counted all of them as
// "defined", so a legacy template that only mentioned the command in a
// comment got no fallback definition and produced a .tex that would not
// compile. The helpers below answer the narrower question instead.

// Comments and inline verbatim are not code: `%` up to the end of the line
// starts a comment unless escaped (the alternation tries `\verb`, then any
// escaped character including `\%`, and only then a bare `%`). The `\verb`
// delimiter may be any non-space, non-letter character — `*` included,
// because `\verb**\resumeAwardHeading*` is the starred form with `*` as its
// delimiter (the first `*` selects the form, the second one delimits).
const NON_CODE = /\\verb\*?([^\sA-Za-z])[^\r\n]*?\1|\\[\s\S]|%[^\r\n]*/g;

/**
 * The document with its comments and inline verbatim blanked out. Everything
 * else — including escaped percent signs — is returned unchanged, so command
 * names keep their positions and spelling.
 *
 * @param {string} tex
 * @returns {string}
 */
export function texCode(tex) {
  return String(tex ?? '').replace(NON_CODE, (token, verbDelimiter) => {
    if (verbDelimiter) return ' '; // keep adjacent tokens apart
    return token[0] === '%' ? '' : token;
  });
}

/**
 * The document with its TeX comments removed. `%` to the end of the line is a
 * comment unless the percent is escaped (`\%`), and it is never printed, so
 * the text a final-text fact check reads must not include it: a custom
 * template's `% old line: grew revenue 45% to $3.2M in 2017` is not a claim
 * the CV makes. Everything that does print stays as written — including an
 * escaped `\%` and the inside of `\verb`, where a percent starts no comment.
 *
 * @param {string} tex
 * @returns {string}
 */
export function stripTexComments(tex) {
  return String(tex ?? '').replace(NON_CODE, (token, verbDelimiter) => {
    if (verbDelimiter) return token; // \verb prints its content
    return token[0] === '%' ? '' : token;
  });
}

/**
 * The document with comments and inline verbatim replaced by spaces of the
 * same length. Indices into the result are indices into the input, so a
 * search for an uncommented `\begin{document}` cannot land in a comment.
 *
 * Ordinary escape tokens stay as written: `\b` of `\begin{document}` is a
 * control word, not something to blank, and masking it would hide the very
 * boundary this is used to find. The contents of a skipped `\iffalse` branch
 * are blanked as well — a document boundary inside one is not the boundary.
 *
 * @param {string} tex
 * @returns {string}
 */
export function texMask(tex) {
  const commentsGone = String(tex ?? '').replace(NON_CODE, (token, verbDelimiter) => {
    if (verbDelimiter) return ' '.repeat(token.length);
    return token[0] === '%' ? ' '.repeat(token.length) : token;
  });
  // A `\begin{document}` inside a skipped `\iffalse … \fi` is not the
  // boundary either: inserting the fallbacks there would put them in code
  // TeX never runs.
  const live = blankFalseBranches(commentsGone, { mask: true });
  // Neither is one stored inside a definition's replacement text:
  // `\newcommand{\unused}{\begin{document}}` names the sequence but never
  // runs it before the real boundary does. Blank every definition statement
  // so the search lands on the boundary TeX actually executes.
  let out = live;
  for (const d of texDefinitions(blankControlSymbols(live))) {
    if (d.stop > d.at) out = out.slice(0, d.at) + ' '.repeat(d.stop - d.at) + out.slice(d.stop);
  }
  return out;
}

// Every LaTeX command-defining form that carries the command name as its
// argument: the newcommand family, xparse's \NewDocumentCommand, and the TeX
// primitives. \let is included because `\let\resumeAwardHeading\relax` is how
// some templates neutralise a macro.
const DEFINERS = String.raw`\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|def|gdef|edef|xdef|let)\*?`;
const CONTROL_WORD = /\\[A-Za-z@]+/g;
const PRIMITIVE_DEFS = new Set(['def', 'gdef', 'edef', 'xdef']);
const BODYLESS_DEFS = new Set(['let']);
const XPARSE_DEFS = new Set(['NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand']);

// A run of backslashes is a series of control symbols: `\\` is a line break,
// so only an odd trailing backslash can start a control word. Blank the pairs
// so `\\newcommand` is the word "newcommand", not a definition.
function blankControlSymbols(code) {
  return code.replace(/\\+/g, (run) => ' '.repeat(run.length - (run.length % 2)) + (run.length % 2 ? '\\' : ''));
}

// The TeX primitives that open a conditional. A control word that merely
// starts with `\if` — \ifthenelse, \iffoo — is not one: it has no \fi, so
// counting it would keep the nesting depth raised past the real \fi.
// `\newif\iffoo` adds its own name.
const PRIMITIVE_IFS = new Set(['if', 'ifcat', 'ifnum', 'ifdim', 'ifodd', 'ifvmode', 'ifhmode',
  'ifmmode', 'ifinner', 'ifvoid', 'ifhbox', 'ifvbox', 'ifx', 'ifeof', 'iftrue', 'iffalse',
  'ifcase', 'ifdefined', 'ifcsname', 'iffontchar', 'ifincsname']);

// When a name becomes a conditional: `\newif\iffoo` defines one, and
// `\let\ifdraft\iftrue` (or with an `=`) aliases one. Both act from where they
// are written, not over the whole file: a \let after a skipped branch does
// not make \ifdraft count inside that branch.
function conditionalEvents(code) {
  const events = [];
  const src = String(code);
  for (const m of src.matchAll(/\\newif\s*\\(if[A-Za-z@]+)/g)) {
    events.push({ at: m.index + m[0].length, name: `\\${m[1]}`, target: null });
  }
  for (const m of src.matchAll(/\\let\s*\\(if[A-Za-z@]+)\s*=?\s*\\(if[A-Za-z@]+)/g)) {
    events.push({ at: m.index + m[0].length, name: `\\${m[1]}`, target: `\\${m[2]}` });
  }
  return events.sort((a, b) => a.at - b.at);
}

// "Is this control word a conditional at that point of the code?"
function conditionalTest(code) {
  const primitive = new Set([...PRIMITIVE_IFS].map((name) => `\\${name}`));
  const made = [];
  const isConditional = (name, at) => primitive.has(name)
    || made.some((e) => e.name === name && e.at <= at);
  for (const e of conditionalEvents(code)) {
    if (e.target === null || isConditional(e.target, e.at)) made.push(e);
  }
  return isConditional;
}

// TeX skips the arm of an \if… that is false: `\iffalse A\else B\fi` runs B
// and `\iftrue A\else B\fi` runs A. Blank the arm that does not run, counting
// any nested \if… / \fi pair so its own \fi does not end the branch early.
// A depth-zero `\else` ends the skipped arm: what follows it is the arm TeX
// does execute, so it stays.
function blankFalseBranches(code, { mask = false } = {}) {
  let out = '';
  let copied = 0;
  let m;
  const isConditional = conditionalTest(code);
  const scan = new RegExp(CONTROL_WORD.source, 'g');
  while ((m = scan.exec(code))) {
    const skipping = m[0] === '\\iffalse' || m[0] === '\\iftrue';
    if (!skipping) continue;
    let depth = 1;
    let elseAt = -1;
    let end = code.length;
    let inner;
    const sub = new RegExp(CONTROL_WORD.source, 'g');
    sub.lastIndex = scan.lastIndex;
    while ((inner = sub.exec(code))) {
      if (inner[0] === '\\fi') {
        depth -= 1;
        if (depth === 0) { end = sub.lastIndex; break; }
      } else if (inner[0] === '\\else' && depth === 1 && elseAt === -1) {
        elseAt = sub.lastIndex;
        if (m[0] === '\\iffalse') { end = elseAt; break; }
      } else if (isConditional(inner[0], inner.index)) {
        depth += 1;
      }
    }
    if (m[0] === '\\iftrue') {
      // Only the \else arm is dead; without an \else nothing is skipped.
      if (elseAt === -1) continue;
      let depthToFi = 1;
      let fiEnd = code.length;
      const sub2 = new RegExp(CONTROL_WORD.source, 'g');
      sub2.lastIndex = elseAt;
      while ((inner = sub2.exec(code))) {
        if (inner[0] === '\\fi') {
          depthToFi -= 1;
          if (depthToFi === 0) { fiEnd = sub2.lastIndex; break; }
        } else if (isConditional(inner[0], inner.index)) {
          depthToFi += 1;
        }
      }
      // The retained arm can hold conditionals of its own: an \iffalse block
      // inside it is still skipped, so process what survived again — from
      // after this \iftrue token, so the scan does not find it again.
      const armStart = scan.lastIndex;
      out += code.slice(copied, armStart)
        + blankFalseBranches(code.slice(armStart, elseAt), { mask })
        + (mask ? ' '.repeat(fiEnd - elseAt) : ' ');
      copied = fiEnd;
      scan.lastIndex = fiEnd;
      continue;
    }
    out += code.slice(copied, m.index) + (mask ? ' '.repeat(end - m.index) : ' ');
    copied = end;
    scan.lastIndex = end;
  }
  return out + code.slice(copied);
}

// Index of the `}` closing the group that opens at `open`, or -1.
function braceGroupEnd(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// The command name carried inside a definition's name argument:
// `{\foo}`, `{ \foo }` and `\foo` all name the same command.
function nameIn(code, from, to) {
  const name = code.slice(from, to).trim().replace(/^\\/, '');
  return /^[A-Za-z@]+$/.test(name) ? name : null;
}

/**
 * Every command definition in `code`, with the span of its replacement text.
 *
 * `name` is the command being defined (without the backslash, or null when
 * the name is something evaluated, `\csname …`). `start`/`end` are the braces
 * around the replacement text — null for `\let`, which has none.
 *
 * `stop` is where the whole definition statement ends — the body's closing
 * brace, or the end of the name for `\let`. Everything between `at` and
 * `stop` belongs to the definition; none of it is a call.
 *
 * @param {string} code - already through texCode and the blanking passes
 * @returns {{name: string|null, at: number, start: number|null, end: number|null, stop: number}[]}
 */
function texDefinitions(code) {
  const out = [];
  const re = new RegExp(DEFINERS, 'g');
  let m;
  const skipSpace = (i) => {
    let j = i;
    while (j < code.length && /\s/.test(code[j])) j += 1;
    return j;
  };
  while ((m = re.exec(code))) {
    let i = skipSpace(m.index + m[0].length);
    let name = null;
    if (code[i] === '{') {
      const end = braceGroupEnd(code, i);
      if (end === -1) continue;
      name = nameIn(code, i + 1, end);
      i = end + 1;
    } else if (code[i] === '\\') {
      // Truncated input (`\def\` at the very end) has no token to read: the
      // definition is incomplete, not a reason to throw out of validation.
      const word = /^\\(?:[A-Za-z@]+|[\s\S])/.exec(code.slice(i));
      if (!word) continue;
      name = /^\\[A-Za-z@]+$/.test(word[0]) ? word[0].slice(1) : null;
      i += word[0].length;
    } else {
      continue;
    }
    let stop = i;

    const kind = m[0].replace(/[\\*]/g, '');
    let start = null;
    let end = null;
    let defaultValue = null;
    if (!BODYLESS_DEFS.has(kind)) {
      if (PRIMITIVE_DEFS.has(kind)) {
        // `\def\foo#1#2{…}`: the parameter text runs up to the body brace.
        let j = i;
        while (j < code.length && code[j] !== '{') {
          if (code[j] === '\\') { j += 2; continue; }
          j += 1;
        }
        if (j < code.length) {
          const close = braceGroupEnd(code, j);
          if (close !== -1) { start = j; end = close; stop = close + 1; }
        }
      } else if (XPARSE_DEFS.has(kind)) {
        // \NewDocumentCommand{\foo}{argument spec}{body}: the first brace
        // group describes the arguments, the second one is the body.
        i = skipSpace(i);
        if (code[i] === '{') {
          const spec = braceGroupEnd(code, i);
          if (spec !== -1) i = skipSpace(spec + 1);
        }
        if (code[i] === '{') {
          const close = braceGroupEnd(code, i);
          if (close !== -1) { start = i; end = close; stop = close + 1; }
        }
      } else {
        // \newcommand family: optional [n] / [default] arguments, then one
        // brace group holding the replacement text. The default is code too:
        // an invocation that leaves the optional argument out runs it.
        const options = [];
        for (;;) {
          i = skipSpace(i);
          if (code[i] !== '[') break;
          const close = code.indexOf(']', i);
          if (close === -1) break;
          options.push(code.slice(i + 1, close));
          i = close + 1;
        }
        if (options.length > 0) {
          defaultValue = /^\s*\d+\s*$/.test(options[0]) ? (options[1] ?? null) : options[0];
        }
        i = skipSpace(i);
        if (code[i] === '{') {
          const close = braceGroupEnd(code, i);
          if (close !== -1) { start = i; end = close; stop = close + 1; }
        }
      }
    }
    out.push({ name, kind, at: m.index, start, end, stop, default: defaultValue });
  }
  return out;
}

// Is the position inside the replacement text of one of the definitions?
function insideBody(definitions, at) {
  return definitions.some((d) => d.start !== null && at > d.start && at < d.end);
}

// A view of `code` with the definitions themselves blanked out — name and
// replacement text both, because neither is run at top level. What is left is
// what TeX executes there.
function topLevelCode(code, definitions) {
  let out = code;
  for (const d of definitions) {
    out = out.slice(0, d.at) + ' '.repeat(d.stop - d.at) + out.slice(d.stop);
  }
  return out;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const callOf = (name) => new RegExp(`\\\\${escapeRegExp(name)}(?![A-Za-z@])`);

// `\gdef` and `\xdef` define globally; the rest are local to the group they
// run in. A `\global` right before the definer makes it global too.
const GLOBAL_DEFS = new Set(['gdef', 'xdef']);

function isGlobalDefinition(code, d) {
  if (GLOBAL_DEFS.has(d.kind)) return true;
  const before = code.slice(0, d.at).trimEnd();
  return before.endsWith('\\global');
}

// The document hooks run their argument where the document begins or ends,
// so a `\newcommand` in one of them is a live definition. They are also the
// two commands whose argument is commonly written on the next line.
const HOOK_ARGUMENTS = new Set(['AtBeginDocument', 'AtEndDocument']);

// The frames open at `at`: `group` for a plain `{ … }`, `end-hook` for an
// \AtEndDocument argument, `arg` for any other argument. A brace that follows
// a control word (`\AtBeginDocument{…}`, `\begin{document}`) is an argument,
// not a group: its content runs where the command puts it. A bare `{ … }` is
// a group, so `{\newcommand{\foo}…}` defines \foo only until it closes.
function braceFrames(code, at) {
  const stack = [];
  for (let i = 0; i < at; i += 1) {
    const ch = code[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === '{') {
      // An argument when the brace follows the command on the same line — or
      // after a line break for the two document hooks, which are always
      // written as `\AtBeginDocument{…}` over several lines. A brace that
      // starts its own line after anything else opens a group.
      let j = i - 1;
      let sameLine = true;
      while (j >= 0 && /\s/.test(code[j])) {
        if (code[j] === '\n' || code[j] === '\r') sameLine = false;
        j -= 1;
      }
      let argument = false;
      let command = null;
      if (j >= 0 && code[j] === '\\') argument = true;
      else if (j >= 0 && /[A-Za-z@]/.test(code[j])) {
        let k = j;
        while (k >= 0 && /[A-Za-z@]/.test(code[k])) k -= 1;
        if (k >= 0 && code[k] === '\\') {
          argument = true;
          command = code.slice(k + 1, j + 1);
        }
      }
      if (argument && !sameLine && !HOOK_ARGUMENTS.has(command)) argument = false;
      // A definition in \AtEndDocument runs at \end{document}: the body has
      // already called it. Keep the frame apart from a plain argument so a
      // body call is not answered by a definition that comes after it.
      stack.push(argument ? (command === 'AtEndDocument' ? 'end-hook' : 'arg') : 'group');
    } else if (ch === '}') {
      stack.pop();
    }
  }
  return stack;
}

// Is `at` inside a plain `{ … }` group?
function inLocalGroup(code, at) {
  return braceFrames(code, at).includes('group');
}

// Is `at` inside an \AtEndDocument argument? A definition there runs after
// the body has already called the command, so it does not answer that call.
function inEndHook(code, at) {
  return braceFrames(code, at).includes('end-hook');
}

// An invocation of `macro` that leaves out its optional argument runs the
// default. TeX looks past spaces for the `[`; when it is not there the
// default text is expanded.
function usesOptionalDefault(text, macro) {
  const re = new RegExp(callOf(macro).source, 'g');
  let m;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length;
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text[i] !== '[') return true;
  }
  return false;
}

/**
 * Does `tex` define the command `name` (given without its leading backslash)?
 *
 * Comments and verbatim are ignored, a bare use of the command is not a
 * definition, and neither is a definition TeX would skip: one inside a
 * `\iffalse … \fi` branch, one hidden behind `\\` (a line break), or one
 * nested inside another macro's body. `\newcommand{\foo}…`,
 * `\newcommand\foo…`, `\def\foo#1{…}`, `\NewDocumentCommand{\foo}{…}{…}`
 * and `\let\foo\relax` all count, and so does a definition inside an
 * ordinary group (`{\gdef\foo{…}}` runs like any other statement).
 *
 * @param {string} tex
 * @param {string} name - command name without the leading backslash
 * @returns {boolean}
 */
export function definesTexCommand(tex, name) {
  if (typeof name !== 'string' || !name) return false;
  const code = blankFalseBranches(blankControlSymbols(texCode(tex)));
  const definitions = texDefinitions(code);
  return definitions.some((d) => d.name === name && !insideBody(definitions, d.at)
    && !inEndHook(code, d.at)
    && (isGlobalDefinition(code, d) || !inLocalGroup(code, d.at)));
}

/**
 * Expand document-local macros before the fact gate drops the preamble.
 * This is deliberately not a TeX interpreter: ordinary positional/default
 * arguments are supported, while reachable dynamic definitions, conditionals
 * and recursive expansion fail closed rather than manufacture a pass.
 */
export function expandTexForFactCheck(tex) {
  const code = stripTexComments(tex);
  const boundary = /\\begin\{document\}/.exec(texMask(code));
  if (!boundary) return code;
  const fail = (name, detail) => { throw new Error(`Cannot verify LaTeX macro \\${name}: ${detail}.`); };
  const definitions = new Map();
  const structuredHeadings = [];
  const localNames = new Set(texDefinitions(blankControlSymbols(texCode(code))).map(d => d.name).filter(Boolean));
  let steps = 0;
  let size = 0;
  let scanned = 0;
  const indexDefinitions = text => {
    scanned += text.length;
    if (scanned > 5_000_000) fail('expansion', 'scanner work exceeds the fact-check limit');
    return new Map(texDefinitions(blankControlSymbols(text)).map(d => [d.at, d]));
  };
  const budget = (text) => {
    size += text.length;
    if (size > 1_000_000) fail('expansion', 'expanded text exceeds the fact-check limit');
    return text;
  };
  const register = (text, d, env) => {
    if (!d.name) fail('definition', 'computed command names are unsupported');
    if (d.kind === 'gdef' || d.kind === 'xdef') fail(d.name, 'global definitions are unsupported');
    if (d.kind === 'providecommand' || d.kind === 'ProvideDocumentCommand') {
      if (env.has(d.name)) return;
      env.set(d.name, { unsupported: 'cannot determine whether a package already defines this fallback' });
      return;
    }
    let signature = text.slice(d.at, d.start ?? d.stop);
    signature = signature.replace(new RegExp(`^${DEFINERS}\\s*(?:\\{\\s*\\\\${escapeRegExp(d.name)}\\s*\\}|\\\\${escapeRegExp(d.name)})(?![A-Za-z@])`), '').trim();
    let count = 0;
    let unsupported = null;
    if (PRIMITIVE_DEFS.has(d.kind)) {
      const params = signature.match(/#\d/g) ?? [];
      count = params.length;
      if (signature !== params.join('') || params.some((p, i) => p !== `#${i + 1}`)) unsupported = 'delimited parameters are unsupported';
    } else if (XPARSE_DEFS.has(d.kind)) {
      const spec = signature.replace(/^\{([\s\S]*)\}$/, '$1').replace(/\s/g, '');
      if (!/^m*$/.test(spec)) unsupported = 'only mandatory xparse arguments are supported';
      count = spec.length;
    } else if (d.kind === 'let') {
      unsupported = 'alias definitions are unsupported';
    } else {
      const n = /^\[(\d+)\]/.exec(signature);
      count = n ? Number(n[1]) : 0;
      if (signature && !n) unsupported = 'unrecognized argument signature';
    }
    if (d.kind === 'edef' || d.kind === 'xdef') unsupported = 'definition-time expansion is unsupported';
    if (count > 9 || d.start === null) unsupported ||= 'incomplete definition';
    env.set(d.name, { body: d.start === null ? '' : text.slice(d.start + 1, d.end), count, default: d.default, unsupported });
  };
  const expand = (text, env, stack = [], emit = true) => {
    let byStart = indexDefinitions(text);
    const scopes = [];
    let out = '';
    const append = value => { if (emit) out += budget(value); };
    for (let i = 0; i < text.length;) {
      const d = byStart.get(i);
      if (d) {
        register(text, d, env);
        i = d.stop;
        continue;
      }
      if (text[i] === '{') {
        const end = braceGroupEnd(text, i);
        if (end === -1) fail('group', 'unbalanced braces');
        append('{' + expand(text.slice(i + 1, end), new Map(env), stack, emit) + '}');
        i = end + 1;
        continue;
      }
      if (text[i] !== '\\') { append(text[i++]); continue; }
      const token = /^\\(?:[A-Za-z@]+|[\s\S])/.exec(text.slice(i))?.[0];
      if (!token) { append(text[i++]); continue; }
      const name = token.slice(1);
      i += token.length;
      if (name === 'verb') {
        if (text[i] === '*') i++;
        const delimiter = text[i++];
        const end = text.indexOf(delimiter, i);
        if (!delimiter || end === -1) fail(name, 'unterminated verbatim');
        append(text.slice(i, end));
        i = end + 1;
        continue;
      }
      if (name === 'begingroup' || name === 'bgroup' || name === 'begin') {
        scopes.push(env);
        env = new Map(env);
      } else if (name === 'endgroup' || name === 'egroup' || name === 'end') {
        if (!scopes.length) fail(name, 'unmatched scope end');
        env = scopes.pop();
      }
      const macro = env.get(name);
      if (/^(?:AtBeginDocument|AtEndDocument|global|gdef|xdef|catcode|csname|expandafter|if\w*|else|fi)$/.test(name)) {
        fail(name, 'dynamic TeX is unsupported');
      }
      if (!emit) {
        if (macro) fail(name, 'preamble macro execution is unsupported');
        continue;
      }
      if (name === ' ') { append(' '); continue; }
      if (!macro) {
        if (/^(?:vspace|hspace|vskip|hskip)$/.test(name)) {
          const length = /^\*?\s*\{[^{}]*\}/.exec(text.slice(i));
          if (length) { i += length[0].length; append(' '); continue; }
        }
        if (localNames.has(name)) fail(name, 'definition is unavailable in this scope');
        if (/^(?:csname|expandafter|edef|xdef|catcode|input|include|if\w*|else|fi)$/.test(name)) fail(name, 'dynamic TeX is unsupported');
        append(token);
        continue;
      }
      if (macro.unsupported) fail(name, macro.unsupported);
      if (stack.includes(name) || stack.length >= 64 || ++steps > 10_000) fail(name, 'recursive or excessive expansion');
      const args = [];
      const skipSpace = () => { while (/\s/.test(text[i] ?? '') && i < text.length) i++; };
      if (macro.default !== null) {
        skipSpace();
        if (text[i] === '[') {
          let end = i + 1;
          for (; end < text.length && text[end] !== ']'; end++) {
            if (text[end] === '{') { const close = braceGroupEnd(text, end); if (close < 0) fail(name, 'unbalanced optional argument'); end = close; }
            else if (text[end] === '\\') end++;
          }
          if (end === text.length) fail(name, 'unterminated optional argument');
          args.push(text.slice(i + 1, end)); i = end + 1;
        } else args.push(macro.default);
      }
      while (args.length < macro.count) {
        skipSpace();
        if (i >= text.length) fail(name, 'missing argument');
        if (text[i] === '{') {
          const end = braceGroupEnd(text, i);
          if (end < 0) fail(name, 'unbalanced argument');
          args.push(text.slice(i + 1, end)); i = end + 1;
        } else {
          const arg = /^\\(?:[A-Za-z@]+|[\s\S])/.exec(text.slice(i))?.[0] ?? text[i];
          args.push(arg); i += arg.length;
        }
      }
      // The fact verifier reads these four semantic fields independently of
      // their visual layout. Keep the call with expanded argument values as
      // well as the visible replacement text; flattening alone loses an
      // employer or institution claim hidden behind a template heading.
      if (name === 'resumeSubheading' && args.length === 4) {
        const fields = args.map(arg => expand(arg, new Map(env), [...stack, name]).replace(/\\[A-Za-z@]+\s*/g, '').replace(/[{}]/g, ''));
        structuredHeadings.push(`\\resumeSubheading${fields.map(field => `{${field}}`).join('')}`);
      }
      if (name === 'resumeItem' && args.length === 1) {
        structuredHeadings.push(`\\resumeItem{${expand(args[0], new Map(env), [...stack, name])}}`);
      }
      // Separate control words before inserting parameter tokens. A delimiter
      // space is swallowed by TeX; braces would incorrectly group the argument.
      const body = macro.body.replace(/\\[A-Za-z@]+|#([1-9])/g, (token, n) => n
        ? (args[Number(n) - 1] ?? fail(name, 'invalid parameter reference')).replace(/(\\[A-Za-z@]+)$/, '$1 ')
        : token + ' ');
      // Rescan replacement tokens with the unread invocation input, so an alias
      // may consume arguments supplied after its call. The step cap also bounds
      // recursive replacements without isolating them from that input.
      text = budget(body) + text.slice(i);
      i = 0;
      byStart = indexDefinitions(text);
    }
    if (scopes.length) fail('group', 'unclosed scope');
    return out;
  };
  expand(code.slice(0, boundary.index), definitions, [], false);
  const bodyStart = boundary.index + boundary[0].length;
  const end = /\\end\{document\}/.exec(texMask(code.slice(bodyStart)));
  const visible = expand(code.slice(bodyStart, end ? bodyStart + end.index : undefined), definitions);
  return [visible, ...structuredHeadings].join('\n');
}

/**
 * Does `tex` call the command `name`? Comments, verbatim and skipped branches
 * are not calls. A replacement body counts only when its macro is invoked.
 * @param {string} tex
 * @param {string} name - command name without the leading backslash
 * @returns {boolean}
 */
export function callsTexCommand(tex, name) {
  if (typeof name !== 'string' || !name) return false;
  const code = blankFalseBranches(blankControlSymbols(texCode(tex)));
  const definitions = texDefinitions(code);
  const call = callOf(name);
  const bodies = new Map();
  for (const d of definitions) {
    if (d.start === null || !d.name) continue;
    const body = code.slice(d.start + 1, d.end);
    const entry = bodies.get(d.name) ?? { text: '', defaults: [] };
    entry.text += `\n${body}`;
    if (d.default != null) entry.defaults.push(d.default);
    bodies.set(d.name, entry);
  }
  // A body is scanned for what it runs, not for what it defines: a nested
  // \newcommand defines a name, it does not call one.
  const executable = (text) => {
    const live = blankFalseBranches(text);
    return topLevelCode(live, texDefinitions(live));
  };
  const queue = [topLevelCode(code, definitions)];
  const expanded = new Set();
  const expandedDefaults = new Set();
  while (queue.length > 0) {
    const text = queue.pop();
    if (call.test(text)) return true;
    for (const [macro, entry] of bodies) {
      if (!callOf(macro).test(text)) continue;
      if (!expanded.has(macro)) {
        expanded.add(macro);
        queue.push(executable(entry.text));
      }
      // A default the replacement text never reads with #1 is consumed and
      // thrown away: `\newcommand{\row}[1][\bad]{plain}\row` runs nothing.
      if (entry.defaults.length > 0 && !expandedDefaults.has(macro)
          && /#\s*1/.test(entry.text) && usesOptionalDefault(text, macro)) {
        expandedDefaults.add(macro);
        for (const def of entry.defaults) queue.push(executable(def));
      }
    }
  }
  return false;
}
