# documents/ — profile intake sources

Drop the documents you already have here, then ask your agent to run the
`intake` mode (see `modes/intake.md`). It extracts text locally, proposes
source-annotated additions to `config/profile.yml` / `cv.md` /
`modes/_profile.md`, and writes nothing without your explicit confirmation.

| Folder | What goes here |
|---|---|
| `cv/` | Master CV (PDF, `.md`, `.tex`, or `.txt`) |
| `linkedin/` | LinkedIn "Save to PDF" export |
| `diplomas/` | Transcripts, degree certificates |
| `references/` | Reference letters |
| `ai-export/` | What an AI assistant you used knows about you, from the prompt in `docs/INTAKE_AI_EXPORT.md` (`.md` or `.txt`) |
| `notes/` | "What I did" notes you save on a report page in the web app, one file per CV Match requirement |

Your source documents here are **user layer**: gitignored, never touched by
the updater, never leaving your machine. `README.md` and `.gitkeep` are the
system-owned scaffold for the folder — they are tracked, and the updater does
maintain them.
Extraction is fully local — `.md`/`.txt`/`.tex` are read directly; PDFs with
a text layer use `pdftotext` if installed (`brew install poppler` /
`apt install poppler-utils`). Scanned/image-only PDFs, images, and `.docx`
are out of scope — convert them first.

Re-runs are idempotent: already-merged sources are fingerprinted in
`data/intake-state.json` and only genuinely new material is proposed again.
When a merged source changes, its last merged text, kept in
`data/intake-snapshots/` (also user layer and gitignored), lets intake propose
from the lines that changed instead of the whole document.
