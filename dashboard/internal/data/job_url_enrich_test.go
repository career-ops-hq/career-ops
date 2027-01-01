package data

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func writeTSV(t *testing.T, dir, name, body string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestNormalizeCompanyIgnoresLegalSuffixPunctuation(t *testing.T) {
	cases := map[string]string{
		"Acme Inc.":               "acme",
		"Acme, Inc.":              "acme",
		"Acme Inc":                "acme",
		"Acme Corp.":              "acme",
		"Acme Ltd.":               "acme",
		"Acme LLC":                "acme",
		"Acme Co., Ltd.":          "acme",
		"Acme Technologies, Inc.": "acme",
		"Acme  Group":             "acme",
		"Acme Labs":               "acme labs",
		"Inc":                     "inc",
	}
	for in, want := range cases {
		if got := normalizeCompany(in); got != want {
			t.Errorf("normalizeCompany(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestJobURLLookupsAcceptCRLFFiles(t *testing.T) {
	dir := t.TempDir()
	input := writeTSV(t, dir, "batch-input.tsv",
		"id\turl\tsource\tnotes\r\n1\thttps://board/1\tsrc\tDev @ Acme | 90% | https://jobs/1\r\n")
	state := writeTSV(t, dir, "batch-state.tsv",
		"id\turl\tstatus\tstarted\tcompleted\treport_num\r\n1\thttps://board/1\tcompleted\ta\tb\t7\r\n")

	got := loadJobURLs(input, state)
	for _, key := range []string{"7", "007"} {
		if got[key] != "https://jobs/1" {
			t.Errorf("loadJobURLs[%q] = %q, want https://jobs/1 (map %q)", key, got[key], got)
		}
	}

	t.Setenv("CAREER_OPS_SCAN_HISTORY", "")
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "data", "scan-history.tsv"), []byte("url\tfirst_seen\tsource\ttitle\tcompany\r\nhttps://jobs/2\t2026-01-01\tx\tDev\tBeta\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	apps := []model.CareerApplication{{Company: "Beta", Role: "Dev"}}
	enrichFromScanHistory(dir, apps)
	if apps[0].JobURL != "https://jobs/2" {
		t.Errorf("enrichFromScanHistory JobURL = %q, want https://jobs/2", apps[0].JobURL)
	}
}

func TestEnrichByCompanyMatchesLegalSuffixVariants(t *testing.T) {
	dir := t.TempDir()
	input := writeTSV(t, dir, "batch-input.tsv",
		"id\turl\tsource\tnotes\n1\thttps://board/1\tsrc\tDev @ Acme, Inc. | 90% | https://jobs/1\n")
	apps := []model.CareerApplication{{Company: "Acme Inc", Role: "Dev"}}
	enrichAppURLsByCompany(input, apps)
	if apps[0].JobURL != "https://jobs/1" {
		t.Errorf("JobURL = %q, want https://jobs/1", apps[0].JobURL)
	}
}

// A scan-history row is the application's posting only when company and title
// both match and one URL does: anything looser opens another job's page.
func TestScanHistoryURLNeedsOneTitleMatch(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CAREER_OPS_SCAN_HISTORY", "")
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	rows := "url\tfirst_seen\tsource\ttitle\tcompany\n" +
		"https://jobs/solo\t2026-01-01\tx\tAccount Executive\tSolo\n" +
		"https://jobs/many-1\t2026-01-01\tx\tAccount Executive\tMany\n" +
		"https://jobs/many-2\t2026-01-01\tx\tStaff Platform Engineer\tMany\n" +
		"https://jobs/twin-1\t2026-01-01\tx\tPlatform Engineer\tTwin\n" +
		"https://jobs/twin-2\t2026-01-01\tx\tPlatform Engineer\tTwin\n" +
		"https://jobs/good-1\t2026-01-01\tx\tAccount Executive\tGood\n" +
		"https://jobs/good-2\t2026-01-01\tx\tPlatform Engineer (Remote)\tGood Inc.\n" +
		"https://jobs/good-2\t2026-02-01\tx\tPlatform Engineer, Remote\tGood\n" +
		"https://jobs/accent\t2026-01-01\tx\tDe\u0301veloppeur\tAccent\n"
	if err := os.WriteFile(filepath.Join(dir, "data", "scan-history.tsv"), []byte(rows), 0o644); err != nil {
		t.Fatal(err)
	}
	apps := []model.CareerApplication{
		{Company: "Solo", Role: "Platform Engineer"},
		{Company: "Many", Role: "Platform Engineer"},
		{Company: "Twin", Role: "Platform Engineer"},
		{Company: "Good", Role: "platform engineer - remote"},
		{Company: "Accent", Role: "D\u00e9veloppeur"},
	}
	enrichFromScanHistory(dir, apps)
	for i, want := range []string{"", "", "", "https://jobs/good-2", "https://jobs/accent"} {
		if apps[i].JobURL != want {
			t.Errorf("%s: JobURL = %q, want %q", apps[i].Company, apps[i].JobURL, want)
		}
	}
}
