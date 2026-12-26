package screens

import (
	"os"
	"path/filepath"
	"testing"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

func newColumnPrefsModel(root string) PipelineModel {
	return NewPipelineModel(theme.NewTheme("auto"), nil, model.PipelineMetrics{}, root, 120, 40)
}

func TestColumnChoicesSurviveANewSession(t *testing.T) {
	root := t.TempDir()
	m := newColumnPrefsModel(root)
	m.colPicker = true
	space := tea.KeyMsg{Type: tea.KeySpace, Runes: []rune{' '}}

	// Hide DATE (default on), then show RPT (default off).
	m, _ = m.handleColPicker(space)
	m.colPickerIdx = int(ColHasReport)
	m, _ = m.handleColPicker(space)
	if m.flash != "" {
		t.Fatalf("unexpected flash: %s", m.flash)
	}

	next := newColumnPrefsModel(root)
	for _, col := range getOptionalCols() {
		want := col.onByDefault
		if col.id == ColDate || col.id == ColHasReport {
			want = !want
		}
		if got := next.colVisible(col.id); got != want {
			t.Errorf("column %s visible = %v, want %v", col.key, got, want)
		}
	}
}

func TestUnreadableColumnPrefsFallBackToDefaults(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "data", "dashboard-prefs.json"), []byte("{broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := newColumnPrefsModel(root)
	if m.flash == "" {
		t.Error("expected a notice about the unreadable preferences")
	}
	for _, col := range getOptionalCols() {
		if got := m.colVisible(col.id); got != col.onByDefault {
			t.Errorf("column %s visible = %v, want default %v", col.key, got, col.onByDefault)
		}
	}
}
