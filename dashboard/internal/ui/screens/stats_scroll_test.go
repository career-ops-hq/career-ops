package screens

import (
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

func sampleScrollStatsModel(width, height int) StatsModel {
	metrics := model.StatsMetrics{
		QualityBarPct: 60.0,
		Archetypes: []model.ArchetypeStat{
			{Label: "AI & ML Engineering", Count: 6, Pct: 60, AvgScore: 4.3},
			{Label: "AI Platform & LLMOps", Count: 4, Pct: 40, AvgScore: 4.1},
		},
		WorkModes: []model.LabelCountStat{
			{Label: "Remote", Count: 7, Pct: 70},
			{Label: "Hybrid", Count: 3, Pct: 30},
		},
		Locations: []model.LabelCountStat{
			{Label: "San Francisco, CA", Count: 5, Pct: 50},
			{Label: "Berlin", Count: 5, Pct: 50},
		},
		ScoreTiers: []model.LabelCountStat{
			{Label: "Elite (≥4.5)", Count: 3, Pct: 30},
			{Label: "Strong (4.0-4.4)", Count: 3, Pct: 30},
			{Label: "Below Bar (<3.0)", Count: 4, Pct: 40},
		},
		SeniorityMix: []model.LabelCountStat{
			{Label: "Senior", Count: 6, Pct: 60},
			{Label: "Lead / Manager", Count: 4, Pct: 40},
		},
	}
	return NewStatsModel(theme.NewTheme("catppuccin-mocha"), metrics, 10, width, height)
}

func TestStatsScrollBoundsResizeAndBottomFill(t *testing.T) {
	m := sampleScrollStatsModel(80, 14) // single-column stacked layout; overflows height 14
	wantMax := m.maxScrollOffset(m.renderBody())
	if wantMax <= 0 {
		t.Fatalf("fixture stats body must overflow viewport, got wantMax=%d", wantMax)
	}

	// Jumping to the bottom fills the viewport cleanly and clamps to wantMax; one k steps back up.
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'G'}})
	if m.scrollOffset != wantMax {
		t.Fatalf("scrollOffset after G = %d, want %d", m.scrollOffset, wantMax)
	}
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'k'}})
	if m.scrollOffset != wantMax-1 {
		t.Fatalf("scrollOffset after k = %d, want %d", m.scrollOffset, wantMax-1)
	}

	// Seeding scrollOffset past max in View() must render the bottom page, not collapse to 1 line.
	m.scrollOffset = wantMax + 200
	rendered := strings.Split(m.View(), "\n")
	if len(rendered) < m.availHeight()+2 {
		t.Fatalf("View() collapsed scrolled bottom page to %d lines, want at least %d", len(rendered), m.availHeight()+2)
	}

	// Resizing onto a wider two-column + taller viewport clamps scrollOffset instead of stranding it past max.
	m.Resize(140, 40)
	widerMax := m.maxScrollOffset(m.renderBody())
	if m.scrollOffset > widerMax {
		t.Fatalf("Resize(140, 40) left scrollOffset=%d > max=%d", m.scrollOffset, widerMax)
	}

	// WindowSizeMsg likewise clamps scrollOffset when expanding taller than the full body.
	m.scrollOffset = 50
	m, _ = m.Update(tea.WindowSizeMsg{Width: 140, Height: 120})
	if m.scrollOffset != 0 {
		t.Fatalf("WindowSizeMsg(140, 120) left scrollOffset=%d, want 0", m.scrollOffset)
	}

	// Tiny terminal (height < 7) keeps Update and View aligned on the availHeight()=3 floor.
	tiny := sampleScrollStatsModel(80, 5)
	tiny, _ = tiny.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'G'}})
	if wantTiny := tiny.maxScrollOffset(tiny.renderBody()); tiny.scrollOffset != wantTiny {
		t.Fatalf("tiny viewport G scrollOffset=%d, want %d", tiny.scrollOffset, wantTiny)
	}

	// g / home jumps straight back to the top.
	tiny, _ = tiny.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'g'}})
	if tiny.scrollOffset != 0 {
		t.Fatalf("scrollOffset after g = %d, want 0", tiny.scrollOffset)
	}
}
