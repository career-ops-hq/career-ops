import path from "node:path";
import { artifactWorkspaceRoot, isRegularContainedFile, pdfPathStatusForReport, readApplications } from "@/lib/career-ops";
import { cvDiskState } from "@/lib/cv-disk-state.mjs";
import { listOutputPdfNames } from "@/lib/output-pdf-names.mjs";
import { reportApplyPdfReady, tailoredCvOnDisk } from "@/lib/tailored-cv-ready.mjs";

type CvRow = { n: string; company: string; trackerMarked?: boolean; reportNumber?: number | null };

export async function readCvDiskForRows(rows: CvRow[]) {
  const filenames = listOutputPdfNames(path.join(artifactWorkspaceRoot(), "output"), isRegularContainedFile);
  // Every company the TRACKER knows, not just the rows whose readiness was
  // asked for: readCvDiskState passes a single row, and a legacy slug another
  // company answers to must be reserved there too, or the link appears and the
  // resolver then 404s. readApplications is cached, so this costs one parse.
  const otherCompanies = readApplications().map((app) => app.company ?? "");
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
