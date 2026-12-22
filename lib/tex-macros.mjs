// Asking a LaTeX source whether it DEFINES a command, the way TeX reads it.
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
 * The document with comments and inline verbatim replaced by spaces of the
 * same length. Indices into the result are indices into the input, so a
 * search for an uncommented `\begin{document}` cannot land in a comment.
 *
 * @param {string} tex
 * @returns {string}
 */
export function texMask(tex) {
  return String(tex ?? '').replace(NON_CODE, (token) => ' '.repeat(token.length));
}

// Every LaTeX command-defining form that carries the command name as its
// argument: the newcommand family, xparse's \NewDocumentCommand, and the TeX
// primitives. \let is included because `\let\resumeAwardHeading\relax` is how
// some templates neutralise a macro.
const DEFINERS = String.raw`\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|def|gdef|edef|xdef|let)\*?`;
const CONTROL_WORD = /\\[A-Za-z@]+/g;

// A run of backslashes is a series of control symbols: `\\` is a line break,
// so only an odd trailing backslash can start a control word. Blank the pairs
// so `\\newcommand` is the word "newcommand", not a definition.
function blankControlSymbols(code) {
  return code.replace(/\\+/g, (run) => ' '.repeat(run.length - (run.length % 2)) + (run.length % 2 ? '\\' : ''));
}

// TeX skips the `\iffalse … \fi` branch: a definition inside it never runs.
// Drop the branch, counting any nested \if… / \fi pair so its own \fi does
// not end the branch early.
function blankFalseBranches(code) {
  let out = '';
  let copied = 0;
  let m;
  CONTROL_WORD.lastIndex = 0;
  while ((m = CONTROL_WORD.exec(code))) {
    if (m[0] !== '\\iffalse') continue;
    let depth = 1;
    let end = code.length;
    let inner;
    const sub = new RegExp(CONTROL_WORD.source, 'g');
    sub.lastIndex = CONTROL_WORD.lastIndex;
    while ((inner = sub.exec(code))) {
      if (inner[0] === '\\fi') {
        depth -= 1;
        if (depth === 0) { end = sub.lastIndex; break; }
      } else if (inner[0].startsWith('\\if')) {
        depth += 1;
      }
    }
    out += `${code.slice(copied, m.index)} `;
    copied = end;
    CONTROL_WORD.lastIndex = end;
  }
  return out + code.slice(copied);
}

// Brace depth at `index`, with escaped braces (`\{`, `\}`) not counted.
// A definition inside braces belongs to a group or to another macro's body:
// it is not the template defining the command for the award list to call.
function braceDepthAt(code, index) {
  let depth = 0;
  for (let i = 0; i < index; i += 1) {
    const ch = code[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth = Math.max(0, depth - 1);
  }
  return depth;
}

/**
 * Does `tex` define the command `name` (given without its leading backslash)?
 *
 * Comments and verbatim are ignored, a bare use of the command is not a
 * definition, and neither is a definition TeX would skip: one inside a
 * `\iffalse … \fi` branch, one hidden behind `\\` (a line break), or one
 * nested inside another macro's body. `\newcommand{\foo}…`,
 * `\newcommand\foo…`, `\def\foo#1{…}`, `\NewDocumentCommand{\foo}{…}{…}` and
 * `\let\foo\relax` all count.
 *
 * @param {string} tex
 * @param {string} name - command name without the leading backslash
 * @returns {boolean}
 */
export function definesTexCommand(tex, name) {
  if (typeof name !== 'string' || !name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const code = blankFalseBranches(blankControlSymbols(texCode(tex)));
  const definition = new RegExp(`${DEFINERS}\\s*\\{?\\s*\\\\${escaped}(?![A-Za-z@])`, 'g');
  let m;
  while ((m = definition.exec(code))) {
    if (braceDepthAt(code, m.index) === 0) return true;
  }
  return false;
}
