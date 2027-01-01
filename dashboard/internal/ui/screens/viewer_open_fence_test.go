package screens

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

// openReport reads a report through NewViewerModel, tabs included, with colors
// on so that the code background shows in the rendered lines.
func openReport(t *testing.T, body string) (ViewerModel, theme.Theme) {
	t.Helper()
	before := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.TrueColor)
	t.Cleanup(func() { lipgloss.SetColorProfile(before) })

	dir := t.TempDir()
	path := filepath.Join(dir, "report.md")
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	th := theme.NewTheme("catppuccin-mocha")
	return NewViewerModel(th, dir, path, "report", 80, 40, model.CareerApplication{}), th
}

// assertDrawnAs checks, for the first rendered line that contains each text,
// whether it is drawn as code.
func assertDrawnAs(t *testing.T, body string, code, notCode []string) {
	t.Helper()
	m, th := openReport(t, body)
	// The style's opening sequence, up to the text it wraps.
	codeOpen, _, _ := strings.Cut(lipgloss.NewStyle().Background(th.Surface).Foreground(th.Text).Render("x"), "x")
	check := func(want string, wantCode bool) {
		t.Helper()
		for _, line := range m.renderedLines {
			if strings.Contains(ansi.Strip(line), want) {
				if got := strings.HasPrefix(line, codeOpen); got != wantCode {
					t.Errorf("%q drawn as code = %v, want %v\nreport:\n%s", want, got, wantCode, body)
				}
				return
			}
		}
		t.Errorf("%q is not shown\nreport:\n%s", want, body)
	}
	for _, want := range code {
		check(want, true)
	}
	for _, want := range notCode {
		check(want, false)
	}
}

func TestViewerOpenCodeBlockInAnswerEndsBeforeTheNextBlock(t *testing.T) {
	for _, tc := range []struct{ name, marker, indent string }{
		{"three spaces", "1. ", "   "},
		{"three spaces under item 10", "10. ", "   "},
		{"tab", "1. ", "\t"},
	} {
		for _, next := range []string{"2. **Level:** Senior", "### Level", "**Level:** Senior", "- Level", "> Level", "| Level | Senior |"} {
			t.Run(tc.name+", then "+next, func(t *testing.T) {
				assertDrawnAs(t, strings.Join([]string{
					"### Selections made",
					"",
					tc.marker + "**Skills:** List:",
					tc.indent + "```",
					tc.indent + "# Databases",
					"",
					tc.indent + "- SQL",
					"",
					next,
					"",
					"## Notes",
				}, "\n"),
					[]string{"# Databases", "- SQL"},
					[]string{"Level", "Notes"})
			})
		}
	}
}

func TestViewerKeepsClosedAndTopLevelCodeBlocks(t *testing.T) {
	for name, lines := range map[string][]string{
		"under a list item":             {"- Run:", "  ```bash", "  # install", "  npm test", "  ```", "after"},
		"tab":                           {"- Run:", "\t```bash", "\tnpm test", "\t```", "after"},
		"nested, after a blank line":    {"- Steps:", "    - Run:", "", "        ```bash", "", "        npm test", "        ```", "", "after"},
		"body at the left edge":         {"1. Run:", "   ```bash", "npm test", "   ```", "2. Next", "", "after"},
		"closed at the left edge":       {"- Run:", "  ```bash", "  npm test", "```", "", "## after"},
		"top level with list and title": {"```yaml", "# title", "- item", "npm test", "```", "after"},
	} {
		t.Run(name, func(t *testing.T) {
			assertDrawnAs(t, strings.Join(lines, "\n"), []string{"npm test"}, []string{"after"})
		})
	}
	// Not set in and never closed: it runs to the end, as in Markdown.
	assertDrawnAs(t, "```\ncode\n\n## Notes", []string{"code", "## Notes"}, nil)
}
