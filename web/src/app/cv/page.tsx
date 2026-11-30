import fs from "node:fs";
import path from "node:path";
import { CvEditor, type CvInitial } from "@/components/cv-editor";
import { careerOpsRoot } from "@/lib/career-ops";

export const dynamic = "force-dynamic";

// The same read GET /api/cv answers with. Reading it here puts the CV text in
// the first HTML, so the editor paints with the document instead of waiting
// for hydration and a client fetch. A missing file is "no CV yet"; any other
// failure stays an error, so an empty editor can never replace a real cv.md.
function readCv(): CvInitial {
  try {
    return { ok: true, content: fs.readFileSync(path.join(careerOpsRoot(), "cv.md"), "utf8"), exists: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, content: "", exists: false };
    return { ok: false };
  }
}

export default function CvPage() {
  return <CvEditor initial={readCv()} />;
}
