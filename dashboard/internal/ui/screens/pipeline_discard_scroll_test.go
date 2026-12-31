package screens

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/santifer/career-ops/dashboard/internal/i18n"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

// openDiscardPicker opens the reason picker for a report that predicts n
// reasons outside the canonical list.
func openDiscardPicker(t *testing.T, n, width, height int) PipelineModel {
	t.Helper()
	i18n.SetLang("en")
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "reports"), 0o755); err != nil {
		t.Fatal(err)
	}
	report := "---\ndiscard_reasons:\n"
	for i := 1; i <= n; i++ {
		report += fmt.Sprintf("  - own reason %02d\n", i)
	}
	if err := os.WriteFile(filepath.Join(root, "reports", "001-fernhollow.md"), []byte(report+"---\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	apps := fitWidthApps()
	apps[0].ReportPath = "reports/001-fernhollow.md"
	m := NewPipelineModel(theme.NewTheme(""), apps, fitWidthMetrics(apps), root, width, height)
	m, _ = m.StartDiscardReasonFlow(apps[0], "SKIP")
	if want := n + len(canonicalDiscardReasons) + 1; len(m.discardOptions) != want {
		t.Fatalf("picker has %d options, want %d", len(m.discardOptions), want)
	}
	return m
}

// assertChoiceOnScreen checks that the row Enter would pick is drawn once, and
// that the view fits, so the terminal cuts nothing off the top.
func assertChoiceOnScreen(t *testing.T, m PipelineModel, when string) {
	t.Helper()
	view := m.View()
	assertViewFits(t, view, m.width, m.height)
	want := "> "
	if m.discardCursor < m.discardPredictedCount {
		want += "★ "
	}
	want += m.discardOptions[m.discardCursor]
	if got := strings.Count(view, want); got != 1 {
		t.Fatalf("%s: selected row %q is drawn %d times, want once:\n%s", when, want, got, view)
	}
	if !strings.Contains(view, i18n.Current.AppTitle) {
		t.Fatalf("%s: the picker pushed the title out of the view", when)
	}
}

func TestDiscardPickerScrollsWithTheCursor(t *testing.T) {
	down := tea.KeyMsg{Type: tea.KeyDown}
	up := tea.KeyMsg{Type: tea.KeyUp}
	for _, height := range []int{12, 16, 24, 40} {
		for _, search := range []string{"", "fernhollow"} {
			for _, predicted := range []int{0, 1, 14, 30} {
				t.Run(fmt.Sprintf("%d rows, search %q, %d predicted", height, search, predicted), func(t *testing.T) {
					m := openDiscardPicker(t, predicted, 80, height)
					m.searchQuery = search
					last := len(m.discardOptions) - 1
					assertChoiceOnScreen(t, m, "on open")
					for i := 1; i <= last; i++ {
						m, _ = m.Update(down)
						assertChoiceOnScreen(t, m, fmt.Sprintf("down %d", i))
					}
					if m.discardOptions[m.discardCursor] != "Other…" {
						t.Fatalf("last option is %q, want Other…", m.discardOptions[m.discardCursor])
					}
					for i := last - 1; i >= 0; i-- {
						m, _ = m.Update(up)
						assertChoiceOnScreen(t, m, fmt.Sprintf("up to %d", i))
					}
				})
			}
		}
	}
}

func TestDiscardPickerKeepsTheChoiceOnScreenAfterAResize(t *testing.T) {
	m := openDiscardPicker(t, 14, 80, 40)
	for _, cursor := range []int{0, 11, len(m.discardOptions) - 1} {
		m.discardCursor = cursor
		for _, height := range []int{40, 16, 12, 30, 24} {
			m, _ = m.Update(tea.WindowSizeMsg{Width: 80, Height: height})
			assertChoiceOnScreen(t, m, fmt.Sprintf("option %d at %d rows", cursor, height))
		}
	}
}

// A window too short for the rest of the screen still shows the selected row
// among its last lines, which are the ones the terminal keeps.
func TestDiscardPickerShowsTheChoiceInATinyWindow(t *testing.T) {
	m := openDiscardPicker(t, 14, 80, 5)
	m.discardCursor = 9
	lines := viewLines(m.View())
	if tail := strings.Join(lines[len(lines)-5:], "\n"); !strings.Contains(tail, "> ★ own reason 10") {
		t.Fatalf("selected row is not in the last 5 lines:\n%s", tail)
	}
}

func TestDiscardPickerSaysWhereItIsOnlyWhenItScrolls(t *testing.T) {
	long := openDiscardPicker(t, 14, 40, 24)
	long.discardCursor = 2
	if view := long.View(); !strings.Contains(view, fmt.Sprintf(" 3/%d", len(long.discardOptions))) {
		t.Fatalf("scrolling picker does not show its position:\n%s", view)
	}
	// Nine rows are not options: the screen around the picker, one body row and
	// the heading. At exactly that height everything fits.
	short := openDiscardPicker(t, 0, 80, 24)
	short.height = len(short.discardOptions) + 9
	position := fmt.Sprintf(" 1/%d", len(short.discardOptions))
	view := short.View()
	assertViewFits(t, view, 80, short.height)
	if strings.Contains(view, position) {
		t.Fatalf("picker that fits shows a position:\n%s", view)
	}
	for _, opt := range short.discardOptions {
		if !strings.Contains(view, opt) {
			t.Fatalf("option %q is missing from a picker that fits:\n%s", opt, view)
		}
	}
	short.height--
	if view := short.View(); !strings.Contains(view, position) {
		t.Fatalf("picker one row too tall does not scroll:\n%s", view)
	}
}

func TestDiscardPickerSavesTheReasonItShows(t *testing.T) {
	m := openDiscardPicker(t, 14, 80, 16)
	for i := 0; i < 9; i++ {
		m, _ = m.Update(tea.KeyMsg{Type: tea.KeyDown})
	}
	assertChoiceOnScreen(t, m, "before Enter")
	_, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	if cmd == nil {
		t.Fatal("Enter did not commit a reason")
	}
	msg, ok := cmd().(PipelineUpdateStatusAndNotesMsg)
	if !ok {
		t.Fatalf("Enter sent %T", cmd())
	}
	if msg.NotesAppend != "SKIP: own reason 10" || msg.NewStatus != "SKIP" {
		t.Fatalf("Enter saved a different reason: %+v", msg)
	}
}
