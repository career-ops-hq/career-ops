import { spawnHeadlessCli } from "@/lib/spawn-cli.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cliSubstitutionNotice, cliUnavailableError, resolveCliOrFallback } from "@/lib/clis";
import { careerOpsRoot, readMemory } from "@/lib/career-ops";
import { codeRootAddDir, resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { assembleDedupContext } from "@/lib/core/discover";
import { makeKnownOfferFilter } from "@/lib/explore-ai";
import { CAPS } from "@/lib/worker-capabilities.mjs";
import { addDirArgs, scopeFrom } from "@/lib/claude-invocation.mjs";
import { grantWithSecretDeny } from "@/lib/apply/planner-secret-deny.mjs";
import { fencingReport } from "@/lib/cli-fencing.mjs";
import { createKimiStderrFilter, parseClaudeEvent } from "@/lib/run-cli-support.mjs";
import { codexFencingSupported } from "@/lib/cli-fencing-probe.mjs";
import { spillOversizedPrompt } from "@/lib/oversized-prompt.mjs";
import { readJsonObject } from "@/lib/json-body";
import { hasYamlContent, loadYaml } from "@/lib/core/yaml-document.mjs";
import { getProfilePath, profileRef, profileNote } from "@/lib/core/profile-path.mjs";
import { exploreFilterFromProfile, exploreLocationClause } from "@/lib/explore-location-filter.mjs";

// Deny list DERIVED, never hand-written: every one of the six advisor argvs
// that spelled its own omitted MultiEdit, which --permission-mode acceptEdits
// then auto-approves (#2185, #2507).
const ADVISOR_SCOPE = scopeFrom("Read,WebFetch,WebSearch,Glob,Grep");

// Isolation and output flags this route adds to the exec argv itself — not
// permission, so not fencing's (#2507), but a Codex build missing one breaks the
// run just as thoroughly, so the capability gate below checks them too.
const CODEX_ISOLATION_FLAGS = ["--strict-config", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check"];
const CODEX_OUTPUT_FLAG = "--output-last-message";

// AI search orchestrates modes/discover.md by running the USER'S configured CLI
// headless (CLI-agnostic, like the assistant). Web hunting is slow → generous
// budget. The agent is a PROPOSER: Write/Edit/Bash are disabled so it structurally
// cannot persist; the only writes happen when the user later ADDs a candidate.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

const OUTPUT_CONTRACT = `

--- OUTPUT CONTRACT (the career-ops WEB is parsing your stream) ---
Follow modes/discover.md exactly. You are running headless for the web:
- You are a PROPOSER — never write a file (Write/Edit/Bash are disabled).
- Emit each candidate as ONE line, never inside a code fence:
  <<offer:{"url":"…","title":"…","company":"…","location":"…","source":"ai-search","why":"…","postedHint":"…","ats":"…","verification":"unconfirmed"}>>
  Valid JSON, one per line, the moment you're confident — stream them as you go.
- Between envelopes, narrate briefly (plain text) what you're searching — shown live as your reasoning.
- Be frugal (~3–6 searches, stop at a strong set). EVERY candidate is UNVERIFIED.
- Be a GENEROUS FINDER, not a judge: when a constraint (location, seniority, stage) can't be confirmed from the shallow signal, INCLUDE + flag the uncertainty in "why" — don't discard. NEVER score or judge fit; the A–F evaluation does that later, with the full JD.
- DEDUP: skip anything already known below; don't re-propose the user's existing companies.
`;

export async function POST(req: Request) {
  const body = await readJsonObject<{ query?: string; cliId?: string }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  const query = typeof body.query === "string" ? body.query.trim() : "";
  const requestedCliId = body.cliId;
  if (!query || !requestedCliId) return Response.json({ error: "query and cliId required" }, { status: 400 });

  const resolved = resolveCliOrFallback(requestedCliId);
  if (!resolved) return Response.json(cliUnavailableError(requestedCliId), { status: 404 });
  const { spec, binPath } = resolved;
  // The CLI actually running: the Codex isolation probe, fencing and argv below
  // are all keyed on it.
  const cliId = spec.id;
  const substitution = cliSubstitutionNotice(resolved);

  // Read the CANONICAL mode at request time — single source of truth, never a
  // homegrown prompt. Missing (older core) → graceful 400 so the Scan tab stays usable.
  let mode: string;
  try {
    mode = fs.readFileSync(path.join(resolveCodeRoot(process.cwd(), process.env), "modes", "discover.md"), "utf8");
  } catch {
    return Response.json({ code: "MODE_MISSING", error: "AI search needs a newer career-ops — update to enable it." }, { status: 400 });
  }

  const { lines, urls: knownUrls } = assembleDedupContext();
  const memory = readMemory();
  const memoryLine = memory.trim() ? `\n\nWHAT YOU KNOW ABOUT THE USER (persistent memory):\n${memory.trim()}` : "";
  const knownBlock = lines.length ? `\n\n--- ALREADY KNOWN (dedup — do NOT propose these) ---\n${lines.join("\n")}` : "";
  const profilePath = getProfilePath(careerOpsRoot());
  let profile: unknown = null;
  try {
    const text = fs.readFileSync(profilePath, "utf8");
    profile = loadYaml(text);
    // loadYaml skips a comment-only file without parsing it, so a bad character
    // there (a NUL byte) would pass. Let js-yaml read it behind a null document.
    // A file with content was parsed already; a valid null document is not reread.
    if (text && !hasYamlContent(text)) loadYaml(`${text}\nnull\n`);
  } catch (err) {
    // A missing profile keeps the generous default; any other failure is reported.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      const reason = err instanceof Error ? err.message.split("\n")[0] : String(err);
      return Response.json({ code: "PROFILE_INVALID", error: `Cannot read ${profilePath}: ${reason}` }, { status: 400 });
    }
  }
  const locationClause = exploreLocationClause(
    exploreFilterFromProfile(profile),
    profilePath,
    profile as Parameters<typeof exploreLocationClause>[2],
  );
  const prompt = `${profileNote(profileRef(careerOpsRoot()))}${mode}${OUTPUT_CONTRACT}${locationClause}${memoryLine}${knownBlock}\n\n--- USER INTENT ---\n${query}\n`;

  const isClaude = cliId === "claude";
  const isCodex = cliId === "codex";

  if (isCodex && !(await codexFencingSupported(binPath, { alsoRequiresInExec: [...CODEX_ISOLATION_FLAGS, CODEX_OUTPUT_FLAG] }))) {
    return Response.json(
      {
        code: "CODEX_UNSUPPORTED",
        error:
          "Codex CLI does not support the required read-only execution flags. Update Codex and try again.",
      },
      { status: 400 },
    );
  }

  // The complete mode, memory and dedup context are embedded in `prompt`.
  // Codex runs in an empty temporary cwd and writes only its final assistant
  // response to a dedicated file. Its normal console transcript includes the
  // full prompt and must never be forwarded to the Web UI.
  let childCwd: string;

  if (isCodex) {
    try {
      childCwd = fs.mkdtempSync(
        path.join(os.tmpdir(), "career-ops-codex-"),
      );
    } catch {
      return Response.json(
        {
          code: "CODEX_TEMP_DIR_FAILED",
          error: "AI search could not create an isolated Codex workspace.",
        },
        { status: 400 },
      );
    }
  } else {
    childCwd = careerOpsRoot();
  }

  const codexResultFile = isCodex
    ? path.join(childCwd, "final-response.txt")
    : undefined;

  // Claude runs in the data root (childCwd above); a split-root install also
  // grants it the code root (#8433), with its .env files denied. Codex keeps its
  // empty temporary cwd.
  const scope = grantWithSecretDeny(
    ADVISOR_SCOPE,
    isClaude ? codeRootAddDir(resolveCodeRoot(process.cwd(), process.env), childCwd) : undefined,
  );
  const buildArgs = (p: string) => isClaude
    ? [
        "-p",
        p,
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--permission-mode",
        "acceptEdits",
        // --strict-mcp-config with no --mcp-config loads ZERO MCP servers, so the
        // tool lists here describe everything this agent can reach. Required for a
        // non-writing worker: without it a user MCP server could supply a write tool
        // the capability record forbids, and cli-fencing refuses to certify that (#2507).
        "--strict-mcp-config",
        "--allowedTools",
        scope.allowed,
        "--disallowedTools",
        scope.disallowed,
        ...addDirArgs(scope.addDir),
      ]
    : isCodex
      ? [
          // Isolation and output only. Approval policy, the sandbox and web
          // access were spelled here by #2361 and now come from fencing, which
          // applies them to every Codex spawn instead of the one route that
          // remembered — and refuses this argv outright if it spells them again.
          "exec",
          ...CODEX_ISOLATION_FLAGS,
          CODEX_OUTPUT_FLAG,
          codexResultFile!,
          p,
        ]
      : spec.args(p);

  // POSIX detached children become process-group leaders. Keeping stdio
  // piped means Node still tracks the Codex process normally.
  const useCodexProcessGroup =
    isCodex && process.platform !== "win32";

  // Declared BEFORE the spawn: fencing can refuse the argv, and the temporary
  // workspace already exists by then. Without this the refusal path would leak
  // one directory per rejected request.
  const cleanupChildCwd = () => {
    if (!isCodex) return;
    try {
      fs.rmSync(childCwd, { recursive: true, force: true });
    } catch {
      /* best-effort temporary-directory cleanup */
    }
  };

  // Proposer-not-writer, as the Claude branch above spells it: Read + WebFetch +
  // WebSearch allowed, every write tool denied. Its web use is search-shaped —
  // it hunts for postings rather than being handed a url to retrieve — so
  // `search`, not the costlier `networkReadOnly`: that is what lets Codex keep
  // the genuine read-only sandbox #2361 gave this route instead of trading it
  // for a writable workspace. Claude is unaffected; its tools are not sandboxed
  // and it still gets WebFetch (see ADVISOR_SCOPE).
  let child;
  let spill: ReturnType<typeof spillOversizedPrompt> | undefined;
  try {
    // The prompt carries the whole modes/_profile.md (readMemory) after the
    // discover mode, the same profile /api/run spills for (#6743). A long one
    // takes the launch past the Windows command line (32,767 UTF-16 units, an
    // opaque `spawn ENAMETOOLONG`). A launch that would not fit gets the prompt
    // in a file in the worker's own cwd, with a pointer in argv; the scope here
    // includes Read, and Codex reads its own temporary workspace. A prompt that
    // fits is passed as before.
    spill = spillOversizedPrompt({
      prompt,
      buildArgs,
      binPath,
      fencing: { cliId, capabilities: CAPS.webSearchOnly },
      root: childCwd,
    });
    child = spawnHeadlessCli(
      binPath,
      spill.args,
      { cwd: childCwd, env: process.env, detached: useCodexProcessGroup },
      { cliId, capabilities: CAPS.webSearchOnly },
    );
  } catch (e) {
    // Fencing refuses an argv that contradicts the capability record. Report it
    // in this route's own error shape rather than letting the throw escape POST
    // as an unhandled rejection and an unstructured 500.
    spill?.cleanup?.();
    cleanupChildCwd();
    return Response.json({ error: e instanceof Error ? e.message : "failed to start the CLI" }, { status: 500 });
  }

  const encoder = new TextEncoder();
  // `closed` + kill timer in the OUTER scope so cancel() can flip `closed` before
  // the child's late handlers run — otherwise they enqueue onto an already-closed
  // controller and throw an uncaught "Controller is already closed" (see #1155).
  let closed = false;
  let killer: ReturnType<typeof setTimeout> | undefined;
  let forceKill: ReturnType<typeof setTimeout> | undefined;

  const isCodexProcessGroupAlive = () => {
    if (!useCodexProcessGroup || !child.pid) return false;

    try {
      process.kill(-child.pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const clearTerminationTimers = () => {
    if (killer) {
      clearTimeout(killer);
      killer = undefined;
    }

    // If the group leader exited but a descendant ignored SIGTERM, retain the
    // SIGKILL fallback until the remaining process group is gone.
    if (forceKill && !isCodexProcessGroupAlive()) {
      clearTimeout(forceKill);
      forceKill = undefined;
    }
  };

  // On POSIX the launcher's own kill reaches the whole process group. A direct
  // signal to the group would hide the stop from the launcher, which would then
  // close the output of this run while a descendant is still writing the answer
  // (spawn-cli.mjs).
  const signalChild = (signal: NodeJS.Signals): boolean => {
    try {
      return child.kill(signal);
    } catch {
      return false;
    }
  };

  const terminateChild = () => {
    const termSent = signalChild("SIGTERM");

    if (!isCodex || !termSent || forceKill) return;

    forceKill = setTimeout(() => {
      signalChild("SIGKILL");
      forceKill = undefined;
    }, 5_000);

    forceKill.unref?.();
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let buf = "";
      let emitted = false;
      let timedOut = false;
      let resultError: string | undefined;
      let codexStderr = "";
      const limitMs = 480_000;
      killer = setTimeout(() => {
        timedOut = true;
        terminateChild();
      }, limitMs);
      const safeClose = () => {
        if (!closed) {
          closed = true;
          clearTerminationTimers();
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      };
      // One JSON event per line, as the assistant sends them (#10357): the AI's
      // text, this route's notices, and a last "complete" event that says whether
      // the CLI finished. In plain text a search that failed looked like one that
      // ended, and a notice could be read as an offer.
      const safeEnqueue = (s: string, type = "notice", failed = false): boolean => {
        if (closed || !s) return false;
        try {
          controller.enqueue(encoder.encode(JSON.stringify({ type, text: s, failed }) + "\n"));
          return true;
        } catch {
          closed = true; // controller already closed underneath us — stop, never crash
          return false;
        }
      };
      // The AI's own text goes through the known-URL filter: an offer the user
      // already has is dropped here, so the browser never needs the whole set.
      // `emitted` still records that the CLI produced output, even when every
      // offer in it was a known one.
      const knownFilter = makeKnownOfferFilter(knownUrls);
      const emitAi = (s: string) => {
        if (!s) return;
        emitted = true;
        safeEnqueue(knownFilter.feed(s), "text");
      };
      // Same honesty as /api/run: a runtime with no verified fencing mechanism
      // runs with its default access, and that must be visible rather than
      // inferred from which CLI happens to be selected (#2507). It leads the
      // stream as a notice event.
      const fencing = fencingReport({ cliId, cliName: spec.name, capabilities: CAPS.webSearchOnly });
      if (fencing.notice) safeEnqueue(`⚠️ ${fencing.notice}

`);
      if (substitution) safeEnqueue(`⚠️ ${substitution}\n\n`);

      // A text delta is the AI's answer. An error result is why the run failed:
      // a usage limit or an overloaded API arrives there, often with no text.
      const readClaudeLine = (line: string) => {
        const event = parseClaudeEvent(line);
        if (event?.text) emitAi(event.text);
        if (event?.error) resultError = event.error;
      };
      const kimiStderr = cliId === "kimi" ? createKimiStderrFilter() : null;
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (d: string) => {
        if (closed) return;

        // Codex's authoritative response is read from codexResultFile after
        // process completion. Drain but do not forward its console transcript.
        if (isCodex) return;

        if (!isClaude) {
          emitAi(d.toString());
          return;
        }
        buf += d.toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) !== -1) {
          readClaudeLine(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      child.stderr.on("data", (d: string) => {
        const s = d.toString();

        if (isCodex) {
          // Normal Codex stderr contains session metadata and the complete
          // prompt. Retain only a bounded private diagnostic signal and never
          // stream it during a successful request.
          codexStderr = (codexStderr + s).slice(-16_000);
          return;
        }

        if (kimiStderr) {
          const errors = kimiStderr.push(s);
          if (errors) safeEnqueue(`\n[${spec.name}] ${errors}\n`);
          return;
        }
        if (/error|not found|denied|fatal/i.test(s)) {
          safeEnqueue(`\n[${spec.name}] ${s.trim()}\n`);
        }
      });
      // How the run ended goes out once, in the last event. A CLI that stopped
      // with an error after one offer, or before any, is not a search that found
      // nothing more.
      const finish = (code?: number | null, signal?: NodeJS.Signals | null, launchError?: Error) => {
        clearTerminationTimers();
        const kimiTail = kimiStderr?.flush();
        if (kimiTail) safeEnqueue(`\n[${spec.name}] ${kimiTail}\n`);
        // The worker is gone, so its spilled prompt is no longer needed.
        spill?.cleanup?.();

        if (closed) {
          cleanupChildCwd();
          return;
        }

        let codexDiagnostics = false;
        if (isCodex) {
          let finalText = "";

          try {
            if (codexResultFile && fs.existsSync(codexResultFile)) {
              finalText = fs.readFileSync(codexResultFile, "utf8").trim();
            }
          } catch {
            /* handled below as missing final output */
          }

          if (finalText) {
            emitAi(finalText);
          } else if (!launchError && code !== 0) {
            const diagnosticText = codexStderr.trim();
            codexDiagnostics = diagnosticText.length > 0;

            if (codexDiagnostics) {
              const lowerDiagnostics = diagnosticText.toLowerCase();
              const diagnosticMarkers = [
                "error",
                "fatal",
                "failed",
                "denied",
                "not found",
                "invalid",
                "unsupported",
              ].filter((marker) => lowerDiagnostics.includes(marker));

              // Codex stderr may contain the complete user prompt. Log only
              // bounded metadata and marker categories, never its contents.
              console.error("[Codex AI search exited without a final response]", {
                exitCode: code ?? "unknown",
                stderrBytes: Buffer.byteLength(diagnosticText, "utf8"),
                stderrLines: diagnosticText.split(/\r?\n/).length,
                diagnosticMarkers,
              });
            }
          }

          cleanupChildCwd();
        } else if (isClaude) {
          readClaudeLine(buf);
        }
        safeEnqueue(knownFilter.flush(), "text");

        // The first that applies, in the assistant's order (#10357). A CLI that
        // ended cleanly without a word gave no reason, so the sign-in is only
        // asked about then.
        const failure = timedOut
          ? `timed out after ${limitMs / 60_000} minutes`
          : resultError
            ? resultError
            : signal
              ? `terminated by ${signal}`
              : launchError
                ? `error launching ${spec.name}: ${launchError.message}`
                : code !== 0
                  ? `exited with code ${code ?? "unknown"}${codexDiagnostics ? "; diagnostic output captured" : ""}`
                  : emitted
                    ? undefined
                    : isCodex
                      ? "no final output from Codex"
                      : "no output. Is the CLI authenticated?";
        if (failure) safeEnqueue(`[${spec.name}: search incomplete — ${failure}]`, "complete", true);
        else safeEnqueue(" ", "complete");
        safeClose();
      };
      child.on("error", (e) => finish(undefined, undefined, e));
      child.on("close", (code, signal) => finish(code, signal));
    },
    cancel() {
      closed = true;

      if (killer) {
        clearTimeout(killer);
        killer = undefined;
      }

      terminateChild();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
