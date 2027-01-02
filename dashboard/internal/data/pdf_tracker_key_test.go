package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// attach-pdf.mjs indexes a CV for a tracker row with no report under the key
// "tracker:<#>". The dashboard keys the manifest on report numbers, so such a
// row must not answer a lookup for any application, and the path reader must
// not offer it for regeneration: it has no source HTML.
func TestPDFIndexTrackerKeyRowIsSkipped(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	t.Setenv("CAREER_OPS_PDF_INDEX", "")
	const generated = "output/cv-jane-doe-002-northwind-2026-06-01.pdf"
	const attached = "output/larkspur-analytics-cv-jane-doe-2026-05-12.pdf"
	reportRow := "002\t" + generated + "\toutput/cv-jane-doe-002-northwind-2026-06-01.html\ta4\t2026-06-01\tcv\n"
	attachedRow := "tracker:7\t" + attached + "\t\t\t2026-05-12\tcv\n"
	header := "# report\tpdf\thtml\tformat\tdate\tkind - written by generate-pdf.mjs, do not edit\n"
	orders := map[string]string{
		"attached row last":  header + reportRow + attachedRow,
		"attached row first": header + attachedRow + reportRow,
	}
	// Report 2 belongs to tracker row #1; tracker row #7 has no report.
	withReport := model.CareerApplication{Number: 1, Company: "Northwind Grocers", ReportNumber: "002"}
	withoutReport := model.CareerApplication{Number: 7, Company: "Larkspur Analytics"}
	for name, index := range orders {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			writeFixture(t, root, "data/pdf-index.tsv", index)
			writeFixture(t, root, generated, "%PDF-1.4\n")
			writeFixture(t, root, attached, "%PDF-1.4\n")

			manifest := LoadPDFManifest(root)
			if entry, ok := manifest.Lookup(withReport); !ok || entry.PDFPath != generated {
				t.Fatalf("report 2 lookup = %+v, %v; want %s", entry, ok, generated)
			}
			if entry, ok := manifest.Lookup(withoutReport); ok {
				t.Fatalf("row #7 resolved through the manifest to %+v; a tracker:<#> row answers no lookup", entry)
			}
			if got := ResolvePDFs(root, withReport, manifest); len(got) != 1 || got[0] != generated {
				t.Fatalf("ResolvePDFs(report 2) = %v; want [%s]", got, generated)
			}

			byPath := LoadPDFEntriesByPath(root)
			entry, ok := byPath[attached]
			if !ok {
				t.Fatalf("path reader dropped the attached row: %v", byPath)
			}
			if entry.HTMLPath != "" || entry.Format != "" {
				t.Fatalf("attached row = %+v; want no HTML and no format, so it cannot be regenerated", entry)
			}
			if byPath[generated].HTMLPath == "" {
				t.Fatalf("report 2's row lost its HTML: %+v", byPath[generated])
			}
		})
	}
}
