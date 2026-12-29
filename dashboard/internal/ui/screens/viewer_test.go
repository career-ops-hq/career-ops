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

func TestViewerCurrentStatusPairsLeadsWithRowStatus(t *testing.T) {
	m := ViewerModel{app: model.CareerApplication{Status: "Interview"}}

	pairs := m.currentStatusPairs()
	if len(pairs) == 0 || pairs[0].Canonical != "Interview" {
		t.Fatalf("currentStatusPairs()[0] = %+v, want Interview leading", pairs[0])
	}
}

func TestViewerRebuildRenderClampsScrollOffset(t *testing.T) {
	m := ViewerModel{
		lines:        []string{"short"},
		scrollOffset: 20,
		width:        80,
		height:       20,
		theme:        theme.NewTheme("catppuccin-mocha"),
	}

	m.rebuildRender()

	maxScroll := len(m.renderedLines) - m.bodyHeight()
	if maxScroll < 0 {
		maxScroll = 0
	}
	if m.scrollOffset > maxScroll {
		t.Fatalf("expected scrollOffset <= %d after rebuild, got %d", maxScroll, m.scrollOffset)
	}
}

func TestRenderInlineElementsLeavesTrailingPunctuationUnstyled(t *testing.T) {
	match := reBareURL.FindString("Visit https://example.com.")

	if match != "https://example.com" {
		t.Fatalf("expected URL match without trailing period, got %q", match)
	}
}

func TestViewerWrapsFencedCodeLines(t *testing.T) {
	m := ViewerModel{
		lines: []string{
			"```",
			strings.Repeat("x", 40),
			"```",
		},
		width:  20,
		height: 20,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}

	rendered := m.renderAll()
	maxWidth := m.width - 6
	if maxWidth < 10 {
		maxWidth = 10
	}

	if len(rendered) < 2 {
		t.Fatalf("expected fenced code to wrap into multiple lines, got %d", len(rendered))
	}
	for _, line := range rendered {
		if width := ansi.StringWidth(line); width > maxWidth {
			t.Fatalf("expected fenced code line width <= %d, got %d for %q", maxWidth, width, ansi.Strip(line))
		}
	}
}

func TestViewerRendersInlineMarkdownBeforeParagraphWrapping(t *testing.T) {
	m := ViewerModel{
		lines: []string{
			"See [documentation](https://example.com/really-long-path) before continuing.",
		},
		width:  30,
		height: 20,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}

	rendered := strings.Join(m.renderAll(), "\n")
	plain := ansi.Strip(rendered)

	if strings.Contains(plain, "[") || strings.Contains(plain, "](") {
		t.Fatalf("expected rendered paragraph to hide markdown link syntax, got %q", plain)
	}
	if !strings.Contains(plain, "documentation") {
		t.Fatalf("expected rendered paragraph to keep link text, got %q", plain)
	}
}

func TestViewerEmptyContentRendersPlaceholder(t *testing.T) {
	m := ViewerModel{
		lines:  nil,
		width:  40,
		height: 10,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}
	m.rebuildRender()

	if len(m.renderedLines) != 0 {
		t.Fatalf("expected zero rendered lines for empty content, got %d", len(m.renderedLines))
	}

	body := ansi.Strip(m.renderBody())
	if !strings.Contains(body, "(empty file)") {
		t.Fatalf("expected empty placeholder, got %q", body)
	}
}

func TestViewerInlineRenderingHandlesMixedTokens(t *testing.T) {
	m := ViewerModel{
		width:  60,
		height: 10,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}

	rendered := m.renderInlineElementsAs(
		"start `code` mid **bold** then [link](https://example.com) end https://bare.example.com.",
		m.theme.Subtext,
	)
	plain := ansi.Strip(rendered)

	for _, want := range []string{"start ", "code", " mid ", "bold", " then ", "link", " end ", "https://bare.example.com"} {
		if !strings.Contains(plain, want) {
			t.Fatalf("expected plain output to contain %q, got %q", want, plain)
		}
	}
	for _, syntax := range []string{"`", "**", "[", "](", "](http"} {
		if strings.Contains(plain, syntax) {
			t.Fatalf("expected markdown syntax %q to be hidden, got %q", syntax, plain)
		}
	}
	if strings.HasSuffix(plain, ".") == false {
		t.Fatalf("expected trailing punctuation outside the bare URL, got %q", plain)
	}
}

func TestViewerIndentsWrappedBlockquoteLines(t *testing.T) {
	m := ViewerModel{
		width:  24,
		height: 20,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}

	rendered := m.styleLine("> " + strings.Repeat("quoted ", 8))
	lines := strings.Split(ansi.Strip(rendered), "\n")

	if len(lines) < 2 {
		t.Fatalf("expected wrapped blockquote to render multiple lines, got %d", len(lines))
	}
	if !strings.HasPrefix(lines[0], "▎ ") {
		t.Fatalf("expected first blockquote line to keep border, got %q", lines[0])
	}
	if !strings.HasPrefix(lines[1], "  ") {
		t.Fatalf("expected wrapped blockquote continuation to align with text, got %q", lines[1])
	}
}

func TestViewerBlockquoteRendersInlineLinksAndFormatting(t *testing.T) {
	m := ViewerModel{
		lines: []string{
			"> See [posting](https://example.com/jobs/1) with **key** `go` details.",
		},
		width:  80,
		height: 20,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}

	rendered := strings.Join(m.renderAll(), "\n")
	plain := ansi.Strip(rendered)

	if strings.Contains(plain, "[") || strings.Contains(plain, "](") || strings.Contains(plain, "**") || strings.Contains(plain, "`") {
		t.Fatalf("expected blockquote markdown syntax to be rendered cleanly, got %q", plain)
	}
	if !strings.Contains(plain, "posting") || !strings.Contains(plain, "key") || !strings.Contains(plain, "go") {
		t.Fatalf("expected blockquote content text preserved, got %q", plain)
	}
	if !strings.Contains(rendered, "https://example.com/jobs/1") {
		t.Fatalf("expected blockquote OSC 8 link URI to be emitted, got %q", rendered)
	}
}

// fileURLFor is the file:// URL the viewer should emit for relPath under root,
// with the leading slash a Windows drive path needs (C:/x becomes /C:/x) and
// spaces and non-ASCII bytes percent-encoded the way OSC 8 URIs require.
func fileURLFor(t *testing.T, root, relPath string) string {
	t.Helper()
	abs, err := filepath.Abs(filepath.Join(root, filepath.FromSlash(relPath)))
	if err != nil {
		t.Fatalf("abs: %v", err)
	}
	forward := filepath.ToSlash(abs)
	if !strings.HasPrefix(forward, "/") {
		forward = "/" + forward
	}
	uri, ok := osc8URI("file://" + forward)
	if !ok {
		t.Fatalf("osc8URI rejected %q", forward)
	}
	return uri
}

func TestViewerLinksCoverLetterAndMarkdownPDFPaths(t *testing.T) {
	root := t.TempDir()
	m := ViewerModel{
		careerOpsPath: root,
		lines: []string{
			"> PDF generated: output/cover.pdf",
			"> [CV](output/cv-example.pdf)",
			"Other: output/acme-staff-cover.pdf and output/notes.pdf and output/cv-../../x.pdf",
		},
		width:  120,
		height: 20,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}
	rendered := m.renderAll()
	joined := strings.Join(rendered, "\n")
	allowed := make(map[string]bool, 3)
	for _, rel := range []string{
		"output/cover.pdf",
		"output/cv-example.pdf",
		"output/acme-staff-cover.pdf",
	} {
		want := fileURLFor(t, root, rel)
		allowed[want] = true
		if !strings.Contains(joined, "\x1b]8;;"+want+"\x07") {
			t.Errorf("expected local PDF link %q in %q", want, joined)
		}
	}
	// Compare each emitted link's whole target against the three allowed ones.
	// A fragment is not enough: Windows drops the trailing dots of a folder
	// name, so "output/cv-../" there is "output/cv-", which is also how the
	// good link "output/cv-example.pdf" starts.
	for _, target := range osc8Targets(joined) {
		if !allowed[target] {
			t.Errorf("unexpected link %q: an unrelated or unsafe PDF must stay plain text", target)
		}
	}
	plain := ansi.Strip(joined)
	for _, staysText := range []string{"output/notes.pdf", "output/cv-../../x.pdf"} {
		if !strings.Contains(plain, staysText) {
			t.Errorf("expected %q to stay in the text unlinked, got %q", staysText, plain)
		}
	}
	if strings.Contains(plain, "](") {
		t.Errorf("markdown PDF link syntax should be hidden, got %q", plain)
	}
}

// osc8Targets returns the URI of every OSC 8 link in s, in order. The closing
// sequence carries no URI, so empty targets are left out.
func osc8Targets(s string) []string {
	const open = "\x1b]8;;"
	var targets []string
	for {
		i := strings.Index(s, open)
		if i < 0 {
			return targets
		}
		s = s[i+len(open):]
		end := strings.IndexByte(s, '\x07')
		if end < 0 {
			return targets
		}
		if target := s[:end]; target != "" {
			targets = append(targets, target)
		}
		s = s[end+1:]
	}
}

func TestViewerReappliesActiveStylesOnWrappedLines(t *testing.T) {
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.ANSI256)
	defer lipgloss.SetColorProfile(prev)

	m := ViewerModel{
		lines:  []string{"**" + strings.Repeat("important ", 8) + "**"},
		width:  30,
		height: 20,
		theme:  theme.NewTheme("catppuccin-mocha"),
	}
	lines := m.renderAll()
	if len(lines) < 3 {
		t.Fatalf("expected the bold span to wrap onto several lines, got %d", len(lines))
	}
	first := reSGR.FindString(lines[0])
	if first == "" {
		t.Fatalf("expected the first line to carry the bold sequence, got %q", lines[0])
	}
	for i, line := range lines {
		if !strings.HasPrefix(line, first) {
			t.Errorf("line %d lost the active style at its start: %q", i, line)
		}
		if !strings.HasSuffix(line, "\x1b[m") && !strings.HasSuffix(line, "\x1b[0m") {
			t.Errorf("line %d leaves the style open at its end: %q", i, line)
		}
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

func TestIsLinkableLocalPDF(t *testing.T) {
	linked := []string{
		"output/cover.pdf", "output/acme-cover.pdf", "output/024-zep-cover-jane-2026-11-07.pdf",
		"output/cv-example.pdf", "output/CV-Example.PDF",
	}
	for _, p := range linked {
		if !isLinkableLocalPDF(p) {
			t.Errorf("%q should be linkable", p)
		}
	}
	plain := []string{
		"output/discover.pdf", "output/recover.pdf", "output/discover-x.pdf",
		"output/%2e%2e/acme-cover.pdf", "output/cv-%2e%2e/%2e%2e/x.pdf", "output/%2E%2E%2Fcover.pdf",
		"output/a/../../cover.pdf", "output/cv-a/../../x-cover.pdf", "output/../cover.pdf",
		"output\\..\\cover.pdf", "output/notes.pdf", "cover.pdf",
	}
	for _, p := range plain {
		if isLinkableLocalPDF(p) {
			t.Errorf("%q must stay plain text", p)
		}
	}
}

func TestViewerLocalPDFLinkEncodesSpacesAndNonASCII(t *testing.T) {
	root := filepath.Join(t.TempDir(), "My Drive é")
	m := ViewerModel{
		careerOpsPath: root,
		lines:         []string{"> PDF generated: output/acme-cover.pdf"},
		width:         120,
		height:        20,
		theme:         theme.NewTheme("catppuccin-mocha"),
	}
	joined := strings.Join(m.renderAll(), "\n")
	want := "\x1b]8;;" + fileURLFor(t, root, "output/acme-cover.pdf") + "\x07"
	if !strings.Contains(joined, want) {
		t.Fatalf("expected encoded link %q in %q", want, joined)
	}
	if !strings.Contains(want, "My%20Drive%20%C3%A9/output/acme-cover.pdf") {
		t.Fatalf("link is not percent-encoded: %q", want)
	}
}
func TestViewerShowsReportNumberAboveDate(t *testing.T) {
	m := ViewerModel{
		lines:  []string{"# Evaluation: X", "", "**Date:** 2026-12-11", "**Score:** 3.9/5"},
		width:  80,
		height: 20,
		theme:  theme.NewTheme("catppuccin-mocha"),
		app:    model.CareerApplication{ReportNumber: "2587"},
	}
	plain := ansi.Strip(strings.Join(m.renderAll(), "\n"))
	numIdx := strings.Index(plain, "#: 2587")
	dateIdx := strings.Index(plain, "Date:")
	if numIdx < 0 || dateIdx < 0 || numIdx > dateIdx {
		t.Fatalf("expected report number line above Date, got %q", plain)
	}

	m.app.ReportNumber = ""
	if strings.Contains(ansi.Strip(strings.Join(m.renderAll(), "\n")), "#:") {
		t.Fatalf("expected no number line without a report number")
	}
}
