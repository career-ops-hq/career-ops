package data

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func writeReport(t *testing.T, body string) (dir, rel string) {
	t.Helper()
	dir = t.TempDir()
	rel = filepath.Join("reports", "001-acme.md")
	if err := os.MkdirAll(filepath.Join(dir, "reports"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, rel), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir, rel
}

func TestLoadReportDiscardReasons(t *testing.T) {
	cases := []struct {
		name string
		body string
		want []string
	}{
		{"quoted ids as the batch prompt writes them",
			"---\ndiscard_reasons:\n  - \"geo_blocker\"\n  - 'comp_below_floor'\nvia: null\n---\n",
			[]string{"geo_blocker", "comp_below_floor"}},
		{"last key of the front matter does not yield the delimiter",
			"---\nscore: 3.1\ndiscard_reasons:\n  - geo_blocker\n---\n# Report\n",
			[]string{"geo_blocker"}},
		{"last line without a newline",
			"---\ndiscard_reasons:\n  - a\n  - b",
			[]string{"a", "b"}},
		{"CRLF",
			"---\r\ndiscard_reasons:\r\n  - \"a\"\r\n  - b\r\n---\r\n",
			[]string{"a", "b"}},
		{"terminal control bytes are dropped",
			"---\ndiscard_reasons:\n  - \"bad\x1b[2Jreason\"\n---\n",
			[]string{"bad[2Jreason"}},
		{"empty list", "---\ndiscard_reasons: []\n---\n", nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir, rel := writeReport(t, c.body)
			got := LoadReportDiscardReasons(dir, rel)
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("got %q, want %q", got, c.want)
			}
		})
	}
}

func TestLoadReportSummaryReadsColonRemoteAndComp(t *testing.T) {
	dir, rel := writeReport(t, "# Report\n\n**Archetype:** Platform\n**TL;DR:** Short.\n**Remote:** Full remote\n**Comp:** USD 180K\n")
	archetype, tldr, remote, comp := LoadReportSummary(dir, rel)
	if archetype != "Platform" || tldr != "Short." {
		t.Fatalf("archetype/tldr = %q/%q", archetype, tldr)
	}
	if remote != "Full remote" || comp != "USD 180K" {
		t.Errorf("remote/comp = %q/%q, want Full remote/USD 180K", remote, comp)
	}
}

func TestLoadReportSummaryEmptyColonFieldStaysEmpty(t *testing.T) {
	dir, rel := writeReport(t, "# Report\n\n**Remote:**\n**Comp:** USD 180K\n")
	_, _, remote, comp := LoadReportSummary(dir, rel)
	if remote != "" {
		t.Errorf("remote = %q, want empty (next line must not be captured)", remote)
	}
	if comp != "USD 180K" {
		t.Errorf("comp = %q, want USD 180K", comp)
	}
}
