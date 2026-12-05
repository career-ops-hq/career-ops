package screens

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

func sampleScrollProgressModel(width, height int) ProgressModel {
	metrics := model.ProgressMetrics{
		RatesDenominator: 10,
		ResponseRate:     40,
		InterviewRate:    20,
		OfferRate:        10,
		FunnelStages: []model.FunnelStage{
			{Label: "Applied", Count: 10, Pct: 100},
			{Label: "Responded", Count: 4, Pct: 40},
			{Label: "Interview", Count: 2, Pct: 20},
			{Label: "Offer", Count: 1, Pct: 10},
		},
		ScoreBuckets: []model.ScoreBucket{
			{Label: "4.5+", Count: 3},
			{Label: "4.0+", Count: 4},
			{Label: "3.5+", Count: 3},
		},
		WeeklyActivity: []model.WeekActivity{
			{Week: "2026-W40", Count: 2},
			{Week: "2026-W41", Count: 3},
			{Week: "2026-W42", Count: 5},
			{Week: "2026-W43", Count: 4},
			{Week: "2026-W44", Count: 6},
		},
	}
	return NewProgressModel(theme.NewTheme("catppuccin-mocha"), metrics, width, height)
}

func TestProgressScrollClampsToMaxOffsetAndFillsViewport(t *testing.T) {
	m := sampleScrollProgressModel(80, 14) // availHeight = 10; body > 10 lines
	bodyLines := strings.Split(m.renderBody(), "\n")
	wantMax := len(bodyLines) - m.availHeight()
	if wantMax <= 0 {
		t.Fatalf("fixture body must overflow viewport, got len=%d avail=%d", len(bodyLines), m.availHeight())
	}

	// Pressing down many times must clamp at wantMax rather than drifting past it.
	for i := 0; i < 60; i++ {
		m, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'j'}})
	}
	if m.scrollOffset != wantMax {
		t.Fatalf("scrollOffset after repeated j = %d, want %d", m.scrollOffset, wantMax)
	}

	// One up key press must immediately move back up from the bottom.
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'k'}})
	if m.scrollOffset != wantMax-1 {
		t.Fatalf("scrollOffset after k = %d, want %d", m.scrollOffset, wantMax-1)
	}

	// Even if scrollOffset was seeded past max, View() renders the full bottom page.
	m.scrollOffset = wantMax + 100
	rendered := strings.Split(m.View(), "\n")
	// header (1 line) + availHeight (10 lines) + help (1 line) = 12 lines
	if len(rendered) < m.availHeight()+2 {
		t.Fatalf("View() collapsed scrolled bottom page to %d lines, expected at least %d", len(rendered), m.availHeight()+2)
	}

	// Resize onto a tall terminal resets overflowed scrollOffset back to 0.
	m.Resize(80, 80)
	if m.scrollOffset != 0 {
		t.Fatalf("scrollOffset after Resize(80, 80) = %d, want 0", m.scrollOffset)
	}
}

func TestParseCoverLetterPathAcceptsBacktickedOutputPath(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "output"), 0o755); err != nil {
		t.Fatalf("mkdir output: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "output", "cover-acme.pdf"), []byte("%PDF-1.4\n"), 0o600); err != nil {
		t.Fatalf("write cover: %v", err)
	}

	lines := []string{"## Cover Letter Draft", "- PDF generated: `output/cover-acme.pdf`"}
	if got := parseCoverLetterPath(lines, root); got != "output/cover-acme.pdf" {
		t.Fatalf("parseCoverLetterPath = %q, want %q", got, "output/cover-acme.pdf")
	}
}
