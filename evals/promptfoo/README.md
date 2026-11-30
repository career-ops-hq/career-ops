# Promptfoo Evaluations — This Repo's Suites

This directory holds this repository's promptfoo eval suites under the
harness-wide convention: one suite per product question, colocated with the
code it tests, always run from the repo the change lives in.

- Suite layout: `<suite>/promptfooconfig.yaml`, one suite per surface.
- Agent entry point: run only the suites here that map to the changed files —
  `npx promptfoo eval -c evals/promptfoo/<suite>/promptfooconfig.yaml`.
- A change in this repo runs this repo's suites; other repos never run ours,
  and we never run theirs. The existing golden-set harness in `evals/` follows
  the same ownership rule and stays the routing gate for #1354.
- New suites: copy the shape of an existing suite; keep assertions
  deterministic-first and reserve llm-rubric for genuine judgment.

The first promptfoo suites land here as career-ops surfaces get exercised;
the reference implementation of the convention lives in the lobsterdog repo
at `evals/promptfoo/`.
