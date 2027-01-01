# Review Before Write (Optional)

An opt-in pattern for people who want every direct agent edit to their candidate files shown and approved first. It is not part of core and nothing in career-ops turns it on. Background: [#4081](https://github.com/career-ops-hq/career-ops/issues/4081).

**This is not a security boundary.** It guards one path, Claude Code's own edit tools, and relies on the agent following an instruction everywhere else. Read [What it does not intercept](#what-it-does-not-intercept) before relying on it.

## The contract

Before the agent changes a protected file, it:

1. Reads the current file, or confirms it does not exist.
2. Shows the exact current-versus-proposed diff in a ```` ```diff ```` block with `--- a/<path>` and `+++ b/<path>` headers naming the file.
3. Stops and waits for your next message to approve that diff. Only that next message counts: if you ask something first, the agent shows the diff again. Reply with the approval and nothing else:
   - for one file: "approved", "yes, go ahead" or "approve it, thanks";
   - for several files: "approve all" (or "approve both"), or "approve" followed by the paths from the diff headers ("approve cv.md and config/profile.yml"). Put a path that contains spaces in backticks or quotes (``approve `writing-samples/work sample.md` ``).

   Any other reply is treated as not approved, and the agent asks again.
4. Applies only the approved change, then shows the resulting diff of what it actually wrote.
5. Shows a new diff and asks again if the change or the files involved change.

A broad request ("improve my CV", "fix my profile") is not approval for a diff you have not seen.

## Claude Code: an opt-in hook

Everything goes in your own `.claude/` folder, which career-ops treats as user-owned.

Add this to `.claude/settings.json` (merge it if you already have hooks):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit|NotebookEdit",
        "hooks": [
          {
            "type": "command",
            "command": "\"$CLAUDE_PROJECT_DIR/.claude/hooks/review-before-write.sh\"",
            "timeout": 10,
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

`"onFailure": "block"` (Claude Code v2.1.295 or later) makes a hook that times out, crashes or cannot start block the edit instead of letting it through.

Save this as `.claude/hooks/review-before-write.sh` and run `chmod +x` on it. It needs `jq`.

```sh
#!/bin/sh
# Opt-in review-before-write guard for career-ops candidate files.
# See docs/REVIEW_BEFORE_WRITE.md. Requires jq.
#
# Denies a direct Claude Code edit to a protected file unless, in this session:
#   1. an assistant message showed a diff whose ---/+++ headers name the file,
#   2. the latest user message is the first one after the most recent such
#      diff, is only an approval, and contains no refusal, deferral or question, and
#   3. if that turn proposed more than one file, every line of the reply is
#      "approve all"/"approve both" or "approve <path>, <path> and <path>",
#      and this file's full path is listed (or the set is approved).
# Otherwise it stays silent and Claude Code's normal permission flow applies.
# It reads the transcript but never writes or logs it.
set -eu

# Paths relative to the project root. A trailing / protects everything under it.
# Edit this list to suit your setup.
PROTECTED="writing-samples/
cv.md
config/profile.yml
config/cv-facts.json
modes/_profile.md
modes/_custom.md
modes/_brief.md
portals.yml
article-digest.md
voice-dna.md
interview-prep/story-bank.md
data/career-profile.yml"

pass() { printf '{}\n'; exit 0; }
deny() {
  jq -n --arg r "$1" \
    '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
  exit 0
}

input="$(cat)"
target="$(printf '%s' "$input" | jq -r '.tool_input.file_path // .tool_input.notebook_path // ""')"
[ -n "$target" ] || pass

root="${CLAUDE_PROJECT_DIR:-$(printf '%s' "$input" | jq -r '.cwd // ""')}"
# Windows sends C:\project\cv.md; compare with forward slashes on both sides.
root="$(printf '%s' "$root" | tr '\\' '/')"
target="$(printf '%s' "$target" | tr '\\' '/')"
case "$target" in
  /*|[A-Za-z]:/*) rel="${target#"${root%/}"/}" ;;
  *) rel="${target#./}" ;;
esac

protected=no
# One entry per line, so an entry may contain spaces ("config/my profile.yml").
# set -f keeps an entry such as config/[draft].yml from expanding as a pattern.
old_ifs="$IFS"
IFS='
'
set -f
for p in $PROTECTED; do
  case "$p" in
    */) case "$rel" in "$p"*) protected=yes ;; esac ;;
    *) [ "$rel" = "$p" ] && protected=yes ;;
  esac
done
set +f
IFS="$old_ifs"
[ "$protected" = yes ] || pass

reason="$rel is protected. Show the exact current-versus-proposed diff for $rel in a \`\`\`diff block with --- a/$rel and +++ b/$rel headers, then wait for the user to approve it in their next message."

transcript="$(printf '%s' "$input" | jq -r '.transcript_path // ""')"
[ -r "$transcript" ] || deny "$reason"

# A proposal for this file is an assistant message holding a ```diff block
# whose ---/+++ headers name it. Header-like lines outside such a block do not
# count. The latest user message counts only if it came after
# the most recent such proposal: an earlier "yes" never approves a later diff.
# Prints "single" or "multi" (how many files that turn proposed), the proposed
# paths as a JSON array, then the answer; prints nothing when there is no
# proposal or no answer after it.
result="$(jq -sr --arg rel "$rel" --arg root "${root%/}" '
  def text: .message.content
    | if type == "string" then . else ([.[]? | select(.type == "text") | .text] | join("\n")) end;
  # Lines inside ```diff blocks only; an empty line separates two blocks.
  # split (a plain string split) and foreach keep the scan linear; the regex
  # splits takes seconds on a diff of a few thousand lines.
  def fenced: [foreach split("\n")[] as $line ({in: false};
    if .in then
      (if ($line | startswith("```")) then {in: false, out: ""} else {in: true, out: $line} end)
    elif ($line | test("^```diff\\s*$")) then {in: true}
    else {in: false} end;
    select(has("out")) | .out)];
  # File headers come in pairs: a "--- " line directly followed by "+++ ".
  # A removed line that starts with "--" inside a hunk is not a header.
  def targets: fenced as $l
    | [range(0; ($l | length) - 1)
        | select(($l[.] | startswith("--- ")) and ($l[. + 1] | startswith("+++ ")))
        | $l[.], $l[. + 1]]
    | map(.[4:] | sub("\t.*$"; "") | sub("^\"(?<p>.*)\"$"; "\(.p)") | sub("^[ab]/"; "")
        | if $root != "" and startswith($root + "/") then .[($root | length) + 1:] else . end)
    | map(select(. != "/dev/null")) | unique;
  # The whole path must match: a diff for docs/cv.md is not a diff for cv.md.
  def names: . == $rel;
  [to_entries[] | .key as $i | .value
    | select(.type == "user" or .type == "assistant")
    | {i: $i, t: .type, x: text} | select(.x != "")
    | .f = (if .t == "assistant" then (.x | targets) else [] end)] as $m
  | ([$m[] | select(any(.f[]; names))] | last | .i // -1) as $d
  | ([$m[] | select(.t == "user")] | last) as $u
  | ([$m[] | select(.t == "user" and .i < $d)] | last | .i // -1) as $p
  # Only the first user message after the diff counts: a question, then "approved",
  # needs the diff shown again.
  | ([$m[] | select(.t == "user" and .i > $d)] | length) as $k
  | if $d < 0 or $u == null or $u.i < $d or $k != 1 then ""
    else ([$m[] | select(.i > $p and .i < $u.i) | .f[]] | unique) as $all
      | (if ($all | length) > 1 then "multi" else "single" end)
        + "\n" + ($all | tojson) + "\n" + $u.x
    end
' "$transcript")"
[ -n "$result" ] || deny "$reason"
scope="$(printf '%s\n' "$result" | head -n 1)"
proposed="$(printf '%s\n' "$result" | sed -n 2p)"
raw="$(printf '%s\n' "$result" | tail -n +3)"
answer="$(printf '%s\n' "$raw" | tr '[:upper:]' '[:lower:]')"
# Reply lines with spacing collapsed and a trailing full stop or ! removed.
tidy() { sed -E 's/[[:space:]]+/ /g; s/^ //; s/ $//; s/[.!]+$//' | grep -v '^$' || true; }

approval='(^|[^a-z])(approved?|go ahead|apply (it|them|all|both))([^a-z]|$)'
printf '%s' "$answer" | grep -Eq "$approval" || deny "$reason"
# For a single file the whole reply must be the approval, optionally after
# "yes" or "ok" and before "thanks": "approved", "yes, go ahead", "approve it,
# thanks". "Should I approve this", "looks good, approved" and "go ahead and
# show me the diff again" ask again.
if [ "$scope" = single ]; then
  ok='(approved?|approves|approve (it|this|that)|go ahead|apply it)'
  printf '%s\n' "$answer" | tidy | tr '\n' ' ' | sed 's/ $//' \
    | grep -Eq "^((yes|ok|okay|sure),? )?(i )?$ok([,.]? (and )?$ok)*([,.]? (thanks|thank you))?\$" \
    || deny "$reason"
fi
# Any refusal fails closed: a wrong "no" costs one more prompt, a wrong "yes" costs your CV.
# Covers not, no, never, cannot, every n't form with a straight or curly
# apostrophe or none (can't, cant, don't, dont...), asks to rework the diff,
# and approvals put off or made conditional ("apply both after I review them",
# "approve config/profile.yml; change cv.md first", "approved if it builds").
# A question is not an approval: "should I approve this?" asks again.
printf '%s' "$answer" | grep -q '?' && deny "$reason"
# Paths are removed first, so writing-samples/first-draft.md is not a deferral.
printf '%s' "$answer" | sed -E 's/`[^`]*`//g; s/"[^"]*"//g; s#[^ ,:]*(/|\.[a-z0-9])[^ ,:]*##g' \
  | grep -Eq "(^|[^a-z])(not|no|nope|never|cannot|[a-z]+n('|’)t|(do|ca|wo|did|does|is|are|was|were|should|could|would)nt|wait|hold|stop|cancel|reject(ed)?|decline[ds]?|den(y|ied)|revise[ds]?|redo|instead|except|first|after|before|until|once|later|when|if|unless|pending|tomorrow)([^a-z]|$)" && deny "$reason"
# When one turn proposed several files, free text is too easy to misread
# ("I approve config/profile.yml and cv.md needs more work"), so the reply must
# use a fixed form. Every non-empty line has to be either
#   approve all | approve both | go ahead with both | apply all ...
# or
#   approve <path>, <path> and <path>     (a/ or b/ prefixes allowed)
# and this file's full path must be listed, unless the set was approved.
# Anything else denies and asks again.
if [ "$scope" = multi ]; then
  lead='^((yes|ok|okay),? )?(i )?'
  setform="${lead}(approved?|approves|apply|go ahead with),? (them )?(all|both)( of (it|them|these|those))?( (changes|diffs|files))?\$"
  item='(([ab]/)?[a-z0-9_][a-z0-9_./-]*|`[^`]+`|"[^"]+")'
  listform="${lead}(approved?|approves|apply):? (the )?$item((,| and|, and) $item)*( (change|changes|diff|diffs))?\$"
  lines="$(printf '%s\n' "$answer" | tidy)"
  [ -n "$lines" ] || deny "$reason"
  printf '%s\n' "$lines" | grep -Evq -e "$setform" -e "$listform" && deny "$reason"
  if ! printf '%s\n' "$lines" | grep -Eq "$setform"; then
    # Split each line into whole items (a `quoted` or "quoted" path, or a bare
    # word), after dropping the opening words, a trailing "change(s)" or
    # "diff(s)", and the separator "and". Remove quotes and a/ or b/. Every item
    # must be a path proposed in that turn, and one must be this file's path.
    # So "approve cv.md and abort" denies, "work sample.md" does not approve
    # work, and case is kept (CV.md does not approve cv.md).
    printf '%s\n' "$raw" | tidy | jq -Rn --arg rel "$rel" --argjson all "$proposed" '
      [inputs
        | sub("^((yes|ok|okay),? )?(i )?(approved?|approves|apply):? (the )?"; ""; "i")
        | sub(" (change|changes|diff|diffs)$"; ""; "i")
        | scan("`[^`]+`|\"[^\"]+\"|[^ ,]+")
        | select(ascii_downcase != "and")
        | sub("^[`\"](?<p>.*)[`\"]$"; "\(.p)") | sub("^[ab]/"; "")] as $items
      | ($items | length) > 0
        and all($items[]; . as $x | any($all[]; . == $x))
        and any($items[]; . == $rel)' | grep -qx true || deny "$reason"
  fi
fi

pass
```

When an edit is blocked, Claude Code passes the reason back to the agent, which should then show the diff and ask. When the checks pass, the hook returns nothing, so your normal permission prompts still apply. It never approves an edit on its own.

The hook reads the session transcript to look for the diff and your approval. It does not write, copy or log anything, so your CV text stays where it was.

## What it intercepts

Direct `Write`, `Edit`, `MultiEdit` and `NotebookEdit` calls from Claude Code to a path on the protected list.

## What it does not intercept

- **Shell commands.** `sed -i`, `>`, `cp`, `mv`, `rm` or `git checkout` through the Bash tool all bypass it. The instruction below is the only guard there.
- **Scripts and generators** that write these files themselves.
- **Other agent CLIs** (Codex, OpenCode, Gemini CLI and the rest), and edits from your editor or any other program.
- **What the approval means.** The hook checks that a ```` ```diff ```` block whose headers name the file by its full path was shown, and that your first message after the most recent such diff is one of the fixed forms in step 3, with no question mark, refusal or deferral ("after I review them", "first", "if") outside the paths. The forms are: for a single file the approval alone ("approved", "yes, go ahead", "approve it, thanks"), for several files "approve all" or "approve" with the paths. It does not read meaning, so any other reply, including friendly extra text, asks again rather than passing. Paths are matched with their case, so approving `CV.md` does not approve `cv.md`, and every path in an "approve <path>" reply has to be one the agent proposed in that turn, so a stray word ("approve cv.md and abort") asks again. A path Git prints quoted with escapes (some non-ASCII names) does not match, so the hook denies and asks again; `git -c core.quotePath=false diff` prints it plainly. It cannot check that the edit matches the diff you approved.
- **Windows.** Backslash paths and drive letters (`C:\project\cv.md`) are converted before matching. This was tested with simulated Windows input, not on a Windows machine.

Subagents were not tested.

## Codex and other agents

Without hooks, the contract can only be an instruction. Put it in `modes/_custom.md`, which `AGENTS.md` already tells agents to read in every mode and which updates leave alone:

```markdown
## Review before write

Before creating, editing, deleting, moving, renaming, formatting or overwriting cv.md,
config/profile.yml, config/cv-facts.json, modes/_profile.md, modes/_custom.md,
modes/_brief.md, portals.yml, article-digest.md, voice-dna.md,
interview-prep/story-bank.md, data/career-profile.yml or anything in writing-samples/:

1. Read the current file, or confirm it does not exist.
2. Show the exact current-versus-proposed diff, including every target path.
3. Stop and wait for a later message from me that explicitly approves that diff.
4. Apply only the approved diff, then show me the resulting diff of what was written.
5. If the content or the paths change, show a new diff and ask again.

A broad request to improve or fix something is not approval for a diff I have not
seen. Shell commands, scripts and other tools are bound by the same rule.
```

This is an agent contract, not a technical control: an agent that ignores the instruction is not stopped.
