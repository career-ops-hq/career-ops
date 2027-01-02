package screens

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

// The Inbox row renders each cell with its own style, and every styled cell
// ends in an ANSI reset. A selected row is painted with the Overlay background,
// so each reset has to carry the background back for the cells that follow,
// the same keepBackground pass renderAppLine runs on tracker rows. Forcing a
// colour profile makes the escapes real in the test's output.
func TestInboxSelectedRowKeepsHighlightAcrossCells(t *testing.T) {
	before := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.TrueColor)
	t.Cleanup(func() { lipgloss.SetColorProfile(before) })

	m := onInbox(t, newInboxModel(t, inboxRows()))
	row := m.pendingView[m.cursor]
	unselected := m.renderPendingLine(row, false)
	selected := m.renderPendingLine(row, true)

	// The style's opening sequence, up to the text it wraps.
	bgOpen, _, _ := strings.Cut(lipgloss.NewStyle().Background(m.theme.Overlay).Render("x"), "x")
	const reset = "\x1b[0m"

	if bgOpen == "" || !strings.Contains(selected, bgOpen) {
		t.Fatalf("selected line has no Overlay background %q: %q", bgOpen, selected)
	}
	if strings.Contains(unselected, bgOpen) {
		t.Fatalf("unselected line carries the selection background: %q", unselected)
	}

	// Every reset inside the row (one at the end of each cell) must be followed
	// by the background escape. The line's own closing reset comes last.
	body := selected
	if i := strings.LastIndex(body, reset); i >= 0 {
		body = body[:i]
	}
	cells := 0
	for rest := body; ; {
		i := strings.Index(rest, reset)
		if i < 0 {
			break
		}
		cells++
		after := rest[i+len(reset):]
		if !strings.HasPrefix(after, bgOpen) {
			t.Errorf("cell reset %d is not followed by the Overlay background; after it comes %q", cells, after)
		}
		rest = after
	}
	if cells == 0 {
		t.Errorf("selected line has no cell resets before its closing reset: %q", selected)
	}
}
