package screens

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// The second job at a company has no CV of its own: `d`, `y` and `D` must say
// so instead of acting on the first job's.
func TestPDFKeysDoNotUseAnotherReportsCV(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	t.Setenv("CAREER_OPS_PDF_INDEX", "")
	root := t.TempDir()
	pdf, html := "output/cv-candidate-015-acme-2026-12-21.pdf", "output/cv-candidate-015-acme.html"
	writePDFFixture(t, root, pdf)
	writePDFFixture(t, root, html)
	writePDFFixture(t, root, "data/pdf-index.tsv")
	index := "015\t" + pdf + "\t" + html + "\tletter\t2026-12-21\tcv\n"
	if err := os.WriteFile(filepath.Join(root, "data", "pdf-index.tsv"), []byte(index), 0o644); err != nil {
		t.Fatal(err)
	}
	job := func(report string) PipelineModel {
		return newPDFTestModel(t, root, []model.CareerApplication{
			{Company: "Acme", Role: "Engineer", Status: "Evaluated", Score: 4, HasScore: true, ReportNumber: report},
		})
	}

	for _, key := range []string{"d", "y", "D"} {
		updated, cmd := job("012").Update(keyMsg(key))
		if cmd != nil {
			t.Fatalf("%s on report 012 acted on report 015's CV: %#v", key, cmd())
		}
		if updated.flash == "" {
			t.Fatalf("%s on report 012 said nothing", key)
		}
		if _, cmd := job("015").Update(keyMsg(key)); cmd == nil {
			t.Fatalf("%s no longer finds report 015's own CV", key)
		}
	}

	// Its own CV under the standard name, with no index line yet.
	writePDFFixture(t, root, "output/012-acme-cv-jane-doe-2026-12-20.pdf")
	_, cmd := job("012").Update(keyMsg("d"))
	if cmd == nil {
		t.Fatal("d does not find report 012's own CV by its standard name")
	}
	if msg, ok := cmd().(PipelineOpenPDFMsg); !ok || !strings.HasSuffix(msg.Path, "012-acme-cv-jane-doe-2026-12-20.pdf") {
		t.Fatalf("d opened %#v", msg)
	}
}

// Row #15 is on report 012 and has no CV. The index has report 015's CV, of
// another company: `d`, `y` and `D` on row #15 must not act on it.
func TestPDFKeysDoNotUseTheTrackerNumberAsAReport(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	t.Setenv("CAREER_OPS_PDF_INDEX", "")
	root := t.TempDir()
	pdf, html := "output/cv-candidate-015-globex-2026-12-21.pdf", "output/cv-candidate-015-globex.html"
	writePDFFixture(t, root, pdf)
	writePDFFixture(t, root, html)
	writePDFFixture(t, root, "data/pdf-index.tsv")
	index := "015\t" + pdf + "\t" + html + "\tletter\t2026-12-21\tcv\n"
	if err := os.WriteFile(filepath.Join(root, "data", "pdf-index.tsv"), []byte(index), 0o644); err != nil {
		t.Fatal(err)
	}
	row := func(company string, number int, report string) PipelineModel {
		return newPDFTestModel(t, root, []model.CareerApplication{
			{Number: number, Company: company, Role: "Engineer", Status: "Evaluated", Score: 4, HasScore: true, ReportNumber: report},
		})
	}

	for _, key := range []string{"d", "y", "D"} {
		updated, cmd := row("Acme", 15, "012").Update(keyMsg(key))
		if cmd != nil {
			t.Errorf("%s on row #15 acted on report 015's CV: %#v", key, cmd())
		} else if updated.flash == "" {
			t.Errorf("%s on row #15 said nothing", key)
		}
		if _, cmd := row("Globex", 3, "015").Update(keyMsg(key)); cmd == nil {
			t.Errorf("%s no longer finds report 015's own CV from row #3", key)
		}
	}
}
