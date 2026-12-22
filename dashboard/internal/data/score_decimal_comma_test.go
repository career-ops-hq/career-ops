package data

import (
	"os"
	"path/filepath"
	"testing"
)

// A score typed with a decimal comma is the same score. The comma used to end
// the match, so the digits after it were read as the whole score: 4,2/5 as 2
// and 3,5/5 as 5.
func TestScoreDecimalComma(t *testing.T) {
	dir := t.TempDir()
	tracker := filepath.Join(dir, "applications.md")

	const content = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-11-01 | Comma | Backend Engineer | 4,2/5 | Applied | — | — | |
| 2 | 2026-11-01 | CommaZero | Backend Engineer | 4,0/5 | Applied | — | — | |
| 3 | 2026-11-01 | CommaHalf | Backend Engineer | 3,5/5 | Applied | — | — | |
| 4 | 2026-11-01 | CommaBold | Backend Engineer | **4,2/5** | Applied | — | — | |
| 5 | 2026-11-01 | Dot | Backend Engineer | 4.2/5 | Applied | — | — | |
| 6 | 2026-11-01 | Whole | Backend Engineer | 4/5 | Applied | — | — | |
`
	if err := os.WriteFile(tracker, []byte(content), 0o644); err != nil {
		t.Fatalf("write tracker: %v", err)
	}

	want := map[string]float64{
		"Comma":     4.2,
		"CommaZero": 4,
		"CommaHalf": 3.5,
		"CommaBold": 4.2,
		"Dot":       4.2,
		"Whole":     4,
	}

	apps := mustParseApplications(t, dir)
	if len(apps) != len(want) {
		t.Fatalf("expected %d rows, got %d", len(want), len(apps))
	}
	for _, a := range apps {
		if !a.HasScore || a.Score != want[a.Company] {
			t.Errorf("%s (%s): Score = %v, HasScore = %v, want %v, true", a.Company, a.ScoreRaw, a.Score, a.HasScore, want[a.Company])
		}
	}
}
