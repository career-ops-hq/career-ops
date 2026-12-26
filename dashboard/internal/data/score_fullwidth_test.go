package data

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A score typed with fullwidth digits is the same score, as parseScore() in
// tracker-parse.mjs reads it. The digits used to be skipped, so ４.２/5 had no
// score and the half-converted ４.2/5 read as 2.
func TestScoreFullwidth(t *testing.T) {
	dir := t.TempDir()
	tracker := filepath.Join(dir, "applications.md")

	const content = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-11-01 | Digits | Backend Engineer | ４.２/5 | Applied | — | — | |
| 2 | 2026-11-01 | Dot | Backend Engineer | ４．２/5 | Applied | — | — | |
| 3 | 2026-11-01 | Comma | Backend Engineer | ４，２/5 | Applied | — | — | |
| 4 | 2026-11-01 | Five | Backend Engineer | ３．９/５ | Applied | — | — | |
| 5 | 2026-11-01 | Mixed | Backend Engineer | ４.2/5 | Applied | — | — | |
| 6 | 2026-11-01 | Whole | Backend Engineer | **０/5** | Applied | — | — | |
| 7 | 2026-11-01 | Superscript | Backend Engineer | 4²/5 | Applied | — | — | |
| 8 | 2026-11-01 | Circled | Backend Engineer | ④/5 | Applied | — | — | |
`
	if err := os.WriteFile(tracker, []byte(content), 0o644); err != nil {
		t.Fatalf("write tracker: %v", err)
	}

	want := map[string]float64{
		"Digits": 4.2,
		"Dot":    4.2,
		"Comma":  4.2,
		"Five":   3.9,
		"Mixed":  4.2,
		"Whole":  0,
	}
	// Not fullwidth digits: parseScore() does not fold these either.
	unscored := map[string]bool{"Superscript": true, "Circled": true}

	apps := mustParseApplications(t, dir)
	if len(apps) != len(want)+len(unscored) {
		t.Fatalf("expected %d rows, got %d", len(want)+len(unscored), len(apps))
	}
	for _, a := range apps {
		if !strings.Contains(content, "| "+a.ScoreRaw+" |") {
			t.Errorf("%s: ScoreRaw = %q, want the cell as typed", a.Company, a.ScoreRaw)
		}
		if unscored[a.Company] {
			if a.HasScore {
				t.Errorf("%s (%s): Score = %v, want no score", a.Company, a.ScoreRaw, a.Score)
			}
			continue
		}
		if !a.HasScore || a.Score != want[a.Company] {
			t.Errorf("%s (%s): Score = %v, HasScore = %v, want %v, true", a.Company, a.ScoreRaw, a.Score, a.HasScore, want[a.Company])
		}
	}
}
