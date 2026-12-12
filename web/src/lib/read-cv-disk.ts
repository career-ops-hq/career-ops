import path from "node:path";
import { careerOpsRoot, isRegularContainedFile, pdfPathStatusForReport } from "@/lib/career-ops";
import { cvDiskState } from "@/lib/cv-disk-state.mjs";
import { listOutputPdfNames } from "@/lib/output-pdf-names.mjs";
import { reportApplyPdfReady, tailoredCvOnDisk } from "@/lib/tailored-cv-ready.mjs";

type CvRow = { n: string; company: string; trackerMarked?: boolean; reportNumber?: number | null };

export async function readCvDiskForRows(rows: CvRow[]) {
  const filenames = listOutputPdfNames(path.join(careerOpsRoot(), "output"), isRegularContainedFile);
  // Every company the tracker knows, so a legacy slug another company answers
  // to now is not read as this row's pre-fold file.
  const otherCompanies = rows.map((row) => row.company);
  const pairs = await Promise.all(
    rows.map(async (row) => {
      // The tracker row and the report are different counters. The caller
      // passes the report number. A missing one is not the tracker row.
      const indexStatus = row.reportNumber == null
        ? "not-found"
        : (await pdfPathStatusForReport(String(row.reportNumber))).status;
      const onDisk = tailoredCvOnDisk({ indexStatus, filenames, company: row.company, reportNumber: row.reportNumber, otherCompanies });
      const disk = cvDiskState({ onDisk, trackerMarked: Boolean(row.trackerMarked) });
      return [row.n, { ...disk, applyPdfReady: reportApplyPdfReady(indexStatus) }] as const;
    }),
  );
  return Object.fromEntries(pairs);
}

export async function readCvDiskState(n: string, company: string, trackerMarked = false, reportNumber: number | null = null) {
  const all = await readCvDiskForRows([{ n, company, trackerMarked, reportNumber }]);
  return all[n] ?? { ...cvDiskState({ onDisk: false, trackerMarked }), applyPdfReady: false };
}
