package data

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// Two jobs at one company: the company search must not hand one of them a CV
// that the index or the file name gives to the other's report.
func TestResolvePDFsKeepsAnotherReportsCVOut(t *testing.T) {
	const (
		batch015    = "output/cv-candidate-015-acme-2026-12-21.pdf"
		batch012    = "output/cv-candidate-012-acme-2026-12-20.pdf"
		batch012Old = "output/cv-candidate-012-acme-2026-12-10.pdf"
		standard012 = "output/012-acme-cv-jane-doe-2026-12-20.pdf"
		canva012    = "output/012-acme-cv-jane-doe-2026-12-20-canva.pdf"
		oldStd012   = "output/012-acme-cv-jane-doe-2026-12-10.pdf"
		standard015 = "output/015-acme-cv-jane-doe-2026-12-21.pdf"
		unnumbered  = "output/cv-jane-doe-acme-2026-12-22.pdf"
		older       = "output/cv-jane-doe-acme-staff-2026-12-01.pdf"
		web1015     = "output/cv-jane-doe-1015-acme-2026-12-21.pdf"
		web1012     = "output/cv-jane-doe-1012-acme-2026-12-20.pdf"
		batch1015   = "output/cv-candidate-1015-acme-2026-12-21.pdf"
		globex015   = "output/cv-candidate-015-globex-2026-12-21.pdf"
	)
	job12 := model.CareerApplication{Number: 3, Company: "Acme", ReportNumber: "012"}
	job1012 := model.CareerApplication{Number: 3, Company: "Acme", ReportNumber: "1012"}
	row15 := model.CareerApplication{Number: 15, Company: "Acme", ReportNumber: "012"}
	index := func(key, pdf string) string {
		return key + "\t" + pdf + "\toutput/cv.html\tletter\t2026-12-21\tcv\n"
	}

	cases := []struct {
		name  string
		app   model.CareerApplication
		index string
		files []string
		want  []string
	}{
		{"index and name say 015", job12, index("015", batch015), []string{batch015}, nil},
		{"only the name says 015", job12, "", []string{batch015}, nil},
		{"only the index says 015", job12, index("015", unnumbered), []string{unnumbered}, nil},
		{"index line without a report, the name says 015", job12, index("", batch015), []string{batch015}, nil},
		{"015's standard name", job12, "", []string{standard015}, nil},
		{"another report's CV does not hide an unnumbered one", job12, index("015", batch015), []string{batch015, older}, []string{older}},
		{"unnumbered CVs stay, newest first", job12, "", []string{older, unnumbered}, []string{unnumbered, older}},
		{"own batch name beats a newer unnumbered CV", job12, "", []string{batch012, batch015, unnumbered}, []string{batch012}},
		{"own standard name is found without an index line", job12, "", []string{standard012, batch015}, []string{standard012}},
		{"number padding does not matter", model.CareerApplication{Company: "Acme", ReportNumber: "12"}, "", []string{batch012Old, standard012}, []string{standard012, batch012Old}},
		{"the index outranks the name", job12, index("015", batch012), []string{batch012}, nil},
		// The tracker # is not the report number: row #12 is on report 40.
		{"the tracker number does not claim a CV", model.CareerApplication{Number: 12, Company: "Acme", ReportNumber: "040"}, "", []string{batch012, standard012}, nil},
		// attach-pdf.mjs indexes a CV for a row without a report as tracker:<#>.
		{"a CV attached to another row", job12, index("tracker:7", unnumbered), []string{unnumbered}, nil},
		{"a row without a report, even when its tracker number matches", model.CareerApplication{Number: 12, Company: "Acme"}, "", []string{batch012, standard012, older}, []string{older}},
		// Row #15 is on report 12, so the CV indexed under 15 is another job's.
		{"the tracker number does not claim another company's indexed CV", row15, index("015", globex015), []string{globex015}, nil},
		{"nor another job's at the same company", row15, index("015", unnumbered), []string{unnumbered}, nil},
		{"nor does it hide the row's own unnumbered CV", row15, index("015", globex015), []string{globex015, older}, []string{older}},
		{"the Canva export of its own CV", job12, "", []string{canva012, unnumbered}, []string{canva012}},
		{"the plain CV comes before its Canva export", job12, "", []string{standard012, canva012}, []string{standard012, canva012}},
		{"a newer Canva export comes before an older plain CV", job12, "", []string{canva012, oldStd012}, []string{canva012, oldStd012}},
		{"another report's number past 999", job1012, "", []string{batch1015, web1015}, nil},
		{"own number past 999 beats a newer unnumbered CV", job1012, "", []string{web1012, batch1015, unnumbered}, []string{web1012}},
		{"a longer company name after the number", job12, "", []string{
			"output/cv-candidate-015-big-acme-2026-12-21.pdf",
			"output/cv-candidate-012-big-acme-2026-12-20.pdf",
			unnumbered,
		}, []string{"output/cv-candidate-012-big-acme-2026-12-20.pdf"}},
		{"a year before the company is not a report", job12, "", []string{"output/cv-jane-doe-2026-acme-staff.pdf"}, []string{"output/cv-jane-doe-2026-acme-staff.pdf"}},
		{"a number in the company name is not a report", model.CareerApplication{Company: "Studio 360", ReportNumber: "012"}, "", []string{"output/cv-jane-doe-studio-360-2026-12-22.pdf"}, []string{"output/cv-jane-doe-studio-360-2026-12-22.pdf"}},
		{"standard names that are not this job's CV", job12, "", []string{
			"output/012-acme-cover-jane-doe-2026-12-20.pdf",
			"output/012-acme-robotics-cv-jane-doe-2026-12-20.pdf",
			"output/012-globex-cv-acme-doe-2026-12-20.pdf",
			"output/012-acme-cv-jane-doe-2026-12-20.overflow.pdf",
			"output/012-acme-cv-jane-doe-2026-12-20-ats.pdf",
		}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CAREER_OPS_TRACKER", "")
			t.Setenv("CAREER_OPS_PDF_INDEX", "")
			root := t.TempDir()
			for _, f := range tc.files {
				writeFixture(t, root, f, "pdf")
			}
			if tc.index != "" {
				writeFixture(t, root, "data/pdf-index.tsv", tc.index)
			}
			got := ResolvePDFs(root, tc.app, LoadPDFManifest(root))
			if len(got) == 0 && len(tc.want) == 0 {
				return
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

// Without a date in the name, the file written last comes first, a Canva
// export included.
func TestResolvePDFsSortsUndatedCanvaExportByMtime(t *testing.T) {
	const (
		plain = "output/cv-jane-doe-acme-staff.pdf"
		canva = "output/cv-jane-doe-acme-staff-canva.pdf"
	)
	t.Setenv("CAREER_OPS_TRACKER", "")
	t.Setenv("CAREER_OPS_PDF_INDEX", "")
	written := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	for _, want := range [][]string{{canva, plain}, {plain, canva}} {
		root := t.TempDir()
		for i, f := range want {
			writeFixture(t, root, f, "pdf")
			at := written.AddDate(0, 0, -i)
			if err := os.Chtimes(filepath.Join(root, filepath.FromSlash(f)), at, at); err != nil {
				t.Fatal(err)
			}
		}
		app := model.CareerApplication{Company: "Acme", ReportNumber: "012"}
		if got := ResolvePDFs(root, app, LoadPDFManifest(root)); !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
}
