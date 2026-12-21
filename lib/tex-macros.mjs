// Asking a LaTeX source whether it DEFINES a command, the way TeX reads it.
//
// A command name turns up in a .tex in more than one shape, and only one of
// them makes the command exist: `\newcommand{\resumeAwardHeading}...`,
// `\providecommand\resumeAwardHeading...`, the xparse `\NewDocumentCommand`
// forms, the TeX primitives (`\def`, `\gdef`, `\let`) — while a comment
// (`% \resumeAwardHeading is unavailable here`) and an ordinary use
// (`\resumeAwardHeading{...}`) define nothing at all.
//
// Checking for the bare name with String#includes counted all three as
// "defined", so a legacy template that only mentioned the command in a
// comment got no fallback definition and produced a .tex that would not
// compile. The helpers below answer the narrower question instead.

// Comments and inline verbatim are not code: `%` up to the end of the line
// starts a comment unless escaped (the alternation tries `\verb`, then any
// escaped character including `\%`, and only then a bare `%`).
const NON_CODE = /\\verb\*?([^\sA-Za-z*])[^\r\n]*?\1|\\[\s\S]|%[^\r\n]*/g;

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

// Every LaTeX command-defining form that carries the command name as its
// argument: the newcommand family, xparse's \NewDocumentCommand, and the TeX
// primitives. \let is included because `\let\resumeAwardHeading\relax` is how
// some templates neutralise a macro.
const DEFINERS = String.raw`\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|def|gdef|edef|xdef|let)\*?`;

/**
 * Does `tex` define the command `name` (given without its leading backslash)?
 *
 * Comments and verbatim are ignored, and a bare use of the command is not a
 * definition. `\newcommand{\foo}…`, `\newcommand\foo…`, `\def\foo#1{…}`,
 * `\NewDocumentCommand{\foo}{…}{…}` and `\let\foo\relax` all count.
 *
 * @param {string} tex
 * @param {string} name - command name without the leading backslash
 * @returns {boolean}
 */
export function definesTexCommand(tex, name) {
  if (typeof name !== 'string' || !name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${DEFINERS}\\s*\\{?\\s*\\\\${escaped}(?![A-Za-z@])`).test(texCode(tex));
}
