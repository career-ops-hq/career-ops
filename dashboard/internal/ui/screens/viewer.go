package screens

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/lipgloss/table"
	"github.com/charmbracelet/x/ansi"

	"github.com/santifer/career-ops/dashboard/internal/data"
	"github.com/santifer/career-ops/dashboard/internal/i18n"
	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

// ViewerClosedMsg is emitted when the viewer is dismissed.
type ViewerClosedMsg struct{}

// ViewerOpenCoverLetterMsg is emitted when the user requests to open the cover letter PDF.
type ViewerOpenCoverLetterMsg struct{ Path string }

// ViewerUpdateStatusMsg is emitted when a status update is requested from the viewer.
type ViewerUpdateStatusMsg struct {
	App       model.CareerApplication
	NewStatus string
}

// ViewerModel implements an integrated file viewer screen.
type ViewerModel struct {
	lines           []string
	renderedLines   []string
	title           string
	scrollOffset    int
	width           int
	height          int
	theme           theme.Theme
	app             model.CareerApplication
	careerOpsPath   string
	coverLetterPath string
	jobURL          string
	statusPicker    bool
	statusCursor    int
	// flash is a one-shot notice rendered in place of the footer, cleared on
	// the next key press (same contract as the pipeline screen's flash).
	flash string
}

// NewViewerModel creates a new file viewer for the given path.
func NewViewerModel(t theme.Theme, careerOpsPath, path, title string, width, height int, app model.CareerApplication) ViewerModel {
	content, err := os.ReadFile(path)
	if err != nil {
		content = []byte("Error reading file: " + err.Error())
	}

	var lines []string
	if len(content) > 0 {
		lines = strings.Split(string(content), "\n")
	}
	for i, line := range lines {
		lines[i] = data.SanitizeTerminalText(line)
	}

	m := ViewerModel{
		lines:           lines,
		title:           data.SanitizeTerminalText(title),
		width:           width,
		height:          height,
		theme:           t,
		app:             app,
		careerOpsPath:   careerOpsPath,
		coverLetterPath: parseCoverLetterPath(lines, careerOpsPath),
		jobURL:          resolveJobURL(app, lines),
	}
	m.rebuildRender()
	return m
}

// parseCoverLetterPath scans the report lines for a "PDF generated: output/..." line
// inside a "## Cover Letter Draft" section and returns the relative path if the file exists.
func parseCoverLetterPath(lines []string, careerOpsPath string) string {
	inCoverSection := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "## Cover Letter Draft") {
			inCoverSection = true
			continue
		}
		if inCoverSection && strings.HasPrefix(trimmed, "## ") {
			break
		}
		if inCoverSection {
			if m := reCoverLetterPDF.FindStringSubmatch(line); m != nil {
				relPath := m[1]
				// The report is model-written from an untrusted posting, so this
				// line is input rather than an instruction: without the guard a
				// crafted ".." component opens any PDF the user can read.
				if !data.IsSafeRepoRelativePath(relPath) {
					continue
				}
				abs := filepath.Join(careerOpsPath, filepath.FromSlash(relPath))
				if _, err := os.Stat(abs); err == nil {
					return relPath
				}
			}
		}
	}
	return ""
}

// resolveJobURL returns the posting URL for the open report: the tracker row's
// JobURL when it is a usable web URL, else the first usable **URL:** header
// line in the report. Anything else (a hostless "https://?x", a local:jds/
// pointer) is skipped rather than handed to the platform opener.
func resolveJobURL(app model.CareerApplication, lines []string) string {
	if isWebURL(app.JobURL) {
		return app.JobURL
	}
	for _, line := range lines {
		if sm := reReportURLLine.FindStringSubmatch(strings.TrimSpace(line)); sm != nil && isWebURL(sm[1]) {
			return sm[1]
		}
	}
	return ""
}

// isWebURL reports whether raw is an absolute http(s) URL with a host.
func isWebURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

// rebuildRender recomputes renderedLines from raw lines using the current width.
func (m *ViewerModel) rebuildRender() {
	m.renderedLines = m.renderAll()
	m.clampScrollOffset()
}

func (m *ViewerModel) clampScrollOffset() {
	maxScroll := len(m.renderedLines) - m.bodyHeight()
	if maxScroll < 0 {
		maxScroll = 0
	}
	if m.scrollOffset > maxScroll {
		m.scrollOffset = maxScroll
	}
	if m.scrollOffset < 0 {
		m.scrollOffset = 0
	}
}

func (m ViewerModel) Init() tea.Cmd {
	return nil
}

func (m *ViewerModel) Resize(width, height int) {
	m.width = width
	m.height = height
	m.rebuildRender()
}

func (m ViewerModel) Update(msg tea.Msg) (ViewerModel, tea.Cmd) {
	switch msg := msg.(type) {
	case StatusUpdateFailedMsg:
		m.flash = i18n.Current.FlashStatusFailed + msg.Err
		return m, nil
	case tea.KeyMsg:
		m.flash = ""
		if m.statusPicker {
			return m.handleStatusPicker(msg)
		}
		switch msg.String() {
		case "q", "esc":
			return m, func() tea.Msg { return ViewerClosedMsg{} }

		case "o":
			if m.jobURL == "" {
				m.flash = i18n.Current.FlashNoURL
				break
			}
			url := m.jobURL
			return m, func() tea.Msg { return PipelineOpenURLMsg{URL: url} }

		case "c":
			m.statusPicker = true
			// The picker's own current-status-first reordering (see
			// getStatusPairs) always places this row's status at index 0.
			m.statusCursor = 0
			m.clampScrollOffset()
			return m, nil

		case "down", "j":
			maxScroll := len(m.renderedLines) - m.bodyHeight()
			if maxScroll < 0 {
				maxScroll = 0
			}
			if m.scrollOffset < maxScroll {
				m.scrollOffset++
			}

		case "up", "k":
			if m.scrollOffset > 0 {
				m.scrollOffset--
			}

		case "pgdown", "ctrl+d":
			jump := m.bodyHeight() / 2
			maxScroll := len(m.renderedLines) - m.bodyHeight()
			if maxScroll < 0 {
				maxScroll = 0
			}
			m.scrollOffset += jump
			if m.scrollOffset > maxScroll {
				m.scrollOffset = maxScroll
			}

		case "pgup", "ctrl+u":
			jump := m.bodyHeight() / 2
			m.scrollOffset -= jump
			if m.scrollOffset < 0 {
				m.scrollOffset = 0
			}

		case "home", "g":
			m.scrollOffset = 0

		case "end", "G":
			maxScroll := len(m.renderedLines) - m.bodyHeight()
			if maxScroll < 0 {
				maxScroll = 0
			}
			m.scrollOffset = maxScroll

		case "L":
			if m.coverLetterPath != "" {
				fullPath := filepath.Join(m.careerOpsPath, filepath.FromSlash(m.coverLetterPath))
				return m, func() tea.Msg { return ViewerOpenCoverLetterMsg{Path: fullPath} }
			}
		}

	case tea.WindowSizeMsg:
		m.width = msg.Width
		m.height = msg.Height
		m.rebuildRender()

	case PipelineOpenFailedMsg:
		// Issue 3913: main.go routes this to the active screen; while the
		// viewer is open, the pipeline's flash line is not on screen.
		m.flash = fmt.Sprintf(i18n.Current.FlashOpenFailed, msg.Target, msg.Err)
	}

	return m, nil
}

func (m ViewerModel) bodyHeight() int {
	h := m.height - 4 // header + footer + padding
	if m.statusPicker {
		h -= (len(m.currentStatusPairs()) + 1)
	}
	if h < 3 {
		h = 3
	}
	return h
}

func (m ViewerModel) View() string {
	header := m.renderHeader()
	body := m.renderBody()
	if m.statusPicker {
		body = m.overlayStatusPicker(body)
	}
	footer := m.renderFooter()

	return lipgloss.JoinVertical(lipgloss.Left, header, body, footer)
}

func (m ViewerModel) renderHeader() string {
	style := lipgloss.NewStyle().
		Bold(true).
		Foreground(m.theme.Text).
		Background(m.theme.Surface).
		Padding(0, 2)

	title := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Blue).Render(m.title)

	right := lipgloss.NewStyle().Foreground(m.theme.Subtext)
	scroll := right.Render(func() string {
		if len(m.renderedLines) == 0 {
			return ""
		}
		pct := 0
		maxScroll := len(m.renderedLines) - m.bodyHeight()
		if maxScroll > 0 {
			pct = m.scrollOffset * 100 / maxScroll
		}
		if m.scrollOffset == 0 {
			return "Top"
		}
		if m.scrollOffset >= maxScroll {
			return "End"
		}
		return func() string {
			s := pct
			return string(rune('0'+s/10%10)) + string(rune('0'+s%10)) + "%"
		}()
	}())

	return oneLine(m.width, style, fitTitleBar(m.width, title, scroll))
}

func (m ViewerModel) renderBody() string {
	bh := m.bodyHeight()
	padStyle := lipgloss.NewStyle().Padding(0, 2)

	if len(m.renderedLines) == 0 {
		emptyStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)
		return padStyle.Render(emptyStyle.Render(i18n.Current.EmptyFile))
	}

	end := m.scrollOffset + bh
	if end > len(m.renderedLines) {
		end = len(m.renderedLines)
	}
	visible := m.renderedLines[m.scrollOffset:end]

	flat := make([]string, bh)
	copy(flat, visible)

	return padStyle.Render(strings.Join(flat, "\n"))
}

// renderAll converts every raw markdown line into visual terminal lines.
func (m ViewerModel) renderAll() []string {
	var styled []string
	i := 0
	for i < len(m.lines) {
		line := m.lines[i]
		trimmed := strings.TrimSpace(line)

		if trimmed == "" {
			styled = append(styled, "")
			i++
			continue
		}

		if isTableLine(line) {
			tableStart := i
			for i < len(m.lines) && isTableLine(m.lines[i]) {
				i++
			}
			styled = append(styled, m.renderTableBlock(m.lines[tableStart:i])...)
			continue
		}

		if strings.HasPrefix(trimmed, "```") {
			i++
			setIn := strings.HasPrefix(line, " ")
			var codeLines []string
			for i < len(m.lines) {
				next := m.lines[i]
				if strings.TrimSpace(next) == "```" {
					i++
					break
				}
				// A set-in block belongs to a list item, such as a saved form
				// answer, and ends where the next block starts at the left edge.
				// Otherwise one that is never closed takes the rest of the report.
				if setIn && !strings.HasPrefix(next, " ") && isSpecialBlockLine(next) {
					break
				}
				codeLines = append(codeLines, next)
				i++
			}
			codeStyle := lipgloss.NewStyle().Background(m.theme.Surface).Foreground(m.theme.Text)
			w := m.width - 6
			if w < 10 {
				w = 10
			}
			for _, cl := range codeLines {
				for _, wl := range strings.Split(ansi.Wrap("  "+cl, w, ""), "\n") {
					styled = append(styled, codeStyle.Render(wl))
				}
			}
			continue
		}

		if isSpecialBlockLine(trimmed) {
			if num := strings.TrimSpace(m.app.ReportNumber); num != "" && strings.HasPrefix(trimmed, "**Date:**") {
				styled = append(styled, m.styleLine("**#:** "+num))
			}
			styled = append(styled, m.styleLine(line))
			i++
			continue
		}

		start := i
		for i < len(m.lines) {
			next := strings.TrimSpace(m.lines[i])
			if next == "" || isSpecialBlockLine(next) {
				break
			}
			i++
		}
		if i > start {
			paraLines := m.lines[start:i]
			para := strings.Join(paraLines, " ")
			w := m.width - 6
			if w < 10 {
				w = 10
			}
			wrapped := m.wrapParagraph(m.renderInlineElements(para), w)
			for _, wl := range wrapped {
				styled = append(styled, wl)
			}
		}
	}

	var flat []string
	for _, s := range styled {
		if strings.IndexByte(s, '\n') >= 0 {
			flat = append(flat, strings.Split(s, "\n")...)
		} else {
			flat = append(flat, s)
		}
	}
	return balanceHyperlinks(balanceStyles(flat))
}

func isTableLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	return len(trimmed) > 1 && trimmed[0] == '|'
}

// isTableSeparator checks if a line is a table separator (|---|---|).
func isTableSeparator(line string) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "|") {
		return false
	}
	cleaned := strings.NewReplacer("|", "", "-", "", ":", "", " ", "").Replace(trimmed)
	return cleaned == ""
}

// parseTableCells splits a table line into trimmed cells.
func parseTableCells(line string) []string {
	trimmed := strings.TrimSpace(line)
	// Remove leading and trailing pipes
	if len(trimmed) > 0 && trimmed[0] == '|' {
		trimmed = trimmed[1:]
	}
	if len(trimmed) > 0 && trimmed[len(trimmed)-1] == '|' {
		trimmed = trimmed[:len(trimmed)-1]
	}
	parts := strings.Split(trimmed, "|")
	cells := make([]string, len(parts))
	for i, p := range parts {
		cells[i] = strings.TrimSpace(p)
	}
	return cells
}

func detectAlignment(sep string) lipgloss.Position {
	s := strings.TrimSpace(sep)
	if strings.HasPrefix(s, ":") && strings.HasSuffix(s, ":") {
		return lipgloss.Center
	}
	if strings.HasSuffix(s, ":") {
		return lipgloss.Right
	}
	return lipgloss.Left
}

func (m ViewerModel) renderTableBlock(lines []string) []string {
	if len(lines) == 0 {
		return nil
	}

	var headers []string
	var dataRows [][]string
	var alignments []lipgloss.Position

	for _, line := range lines {
		if isTableSeparator(line) {
			if len(alignments) == 0 {
				for _, cell := range parseTableCells(line) {
					alignments = append(alignments, detectAlignment(cell))
				}
			}
			continue
		}
		cells := parseTableCells(line)
		rendered := make([]string, len(cells))
		for i, c := range cells {
			rendered[i] = m.renderInlineElements(c)
		}
		if headers == nil {
			headers = rendered
		} else {
			dataRows = append(dataRows, rendered)
		}
	}

	if len(headers) == 0 {
		var result []string
		for _, line := range lines {
			result = append(result, m.styleLine(line))
		}
		return result
	}

	w := m.width - 6
	if w < 10 {
		w = 10
	}

	borderStyle := lipgloss.NewStyle().Foreground(m.theme.Overlay)
	t := table.New().
		Width(w).
		Wrap(true).
		BorderStyle(borderStyle).
		BorderTop(true).BorderBottom(true).
		BorderLeft(true).BorderRight(true).
		BorderHeader(true).BorderColumn(true)

	t.Headers(headers...)
	if len(dataRows) > 0 {
		t.Rows(dataRows...)
	}

	t.StyleFunc(func(row, col int) lipgloss.Style {
		st := lipgloss.NewStyle().Padding(0, 1)
		if row == table.HeaderRow {
			return st.Bold(true).Foreground(m.theme.Sky)
		}
		if col < len(alignments) {
			st = st.Align(alignments[col])
		}
		return st.Foreground(m.theme.Text)
	})

	return strings.Split(t.String(), "\n")
}

var (
	reBold           = regexp.MustCompile(`\*\*([^*]+)\*\*`)
	reLink           = regexp.MustCompile(`\[([^\]]+)\]\(((?:[^()]|\([^()]*\))+)\)`) // one level of balanced parens in the destination, as CommonMark allows
	reBareURL        = regexp.MustCompile(`https?://\S*[^\s\)\]\.,;:!?]`)
	reInlineCode     = regexp.MustCompile("`([^`]+)`")
	reListNumber     = regexp.MustCompile(`^(\s*\d+\.\s+)(.*)$`)
	reCoverLetterPDF = regexp.MustCompile("PDF generated:\\s*`?(output/[^\\s`]+\\.pdf)`?")
	reReportURLLine  = regexp.MustCompile(`^\*\*URL:\*\*\s*(\S+)`)
	reRelPDFPath     = regexp.MustCompile(`output/[^\s\)\]\.,;:!?"']+\.pdf`)
)

func isHeadingLine(line string) bool {
	return strings.HasPrefix(line, "# ") ||
		strings.HasPrefix(line, "## ") ||
		strings.HasPrefix(line, "### ") ||
		strings.HasPrefix(line, "#### ") ||
		strings.HasPrefix(line, "##### ") ||
		strings.HasPrefix(line, "###### ")
}

func isSpecialBlockLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	return isHeadingLine(trimmed) ||
		trimmed == "---" || trimmed == "***" ||
		strings.HasPrefix(trimmed, "> ") ||
		strings.HasPrefix(trimmed, "|") ||
		strings.HasPrefix(trimmed, "```") ||
		strings.HasPrefix(trimmed, "- ") ||
		strings.HasPrefix(trimmed, "* ") ||
		reListNumber.MatchString(trimmed) ||
		(strings.HasPrefix(trimmed, "**") && strings.Contains(trimmed, ":**"))
}

func (m ViewerModel) wrapParagraph(text string, width int) []string {
	if width <= 0 {
		return []string{text}
	}
	wrapped := ansi.Wrap(text, width, "")
	return strings.Split(wrapped, "\n")
}

func (m ViewerModel) renderInlineElements(line string) string {
	return m.renderInlineElementsAs(line, m.theme.Subtext)
}

// renderInlineElementsAs walks the raw line once and reapplies baseColor around
// every plain-text span, so resets emitted by inline tokens (code, bold, link,
// bare URL) don't leak through to subsequent text.
func (m ViewerModel) renderInlineElementsAs(line string, baseColor lipgloss.Color) string {
	baseStyle := lipgloss.NewStyle().Foreground(baseColor)
	codeStyle := lipgloss.NewStyle().Background(m.theme.Surface).Foreground(m.theme.Text)
	boldStyle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Yellow)
	linkStyle := lipgloss.NewStyle().Foreground(m.theme.Blue)

	var b strings.Builder
	rest := line
	for rest != "" {
		match := findInlineMatch(rest, codeStyle, boldStyle, linkStyle, m.careerOpsPath)
		if match == nil {
			b.WriteString(baseStyle.Render(rest))
			break
		}
		if match.start > 0 {
			b.WriteString(baseStyle.Render(rest[:match.start]))
		}
		b.WriteString(match.rendered)
		rest = rest[match.end:]
	}
	return b.String()
}

type inlineMatch struct {
	start, end int
	rendered   string
}

// isLinkableLocalPDF reports whether relPath names a generated CV or cover
// letter under output/ that is safe to open: repo-relative with no ".." and a
// file name that starts with "cv-" or has the "-cover" / "cover" stem the
// generators write. Report text is derived from job postings (untrusted), so
// any other output/ file stays plain text.
func isLinkableLocalPDF(relPath string) bool {
	if !strings.HasPrefix(relPath, "output/") || !strings.HasSuffix(strings.ToLower(relPath), ".pdf") {
		return false
	}
	// A "%" could be decoded into "..", "/" or "\" by whatever opens the
	// file:// link, so percent-encoded text never becomes a link.
	if strings.ContainsAny(relPath, "%\\") {
		return false
	}
	// Reject ".." before the path is cleaned: "output/a/../../x.pdf" cleans to
	// a file outside output/.
	for _, seg := range strings.Split(relPath, "/") {
		if seg == ".." {
			return false
		}
	}
	if !data.IsSafeRepoRelativePath(relPath) {
		return false
	}
	base := strings.ToLower(relPath[strings.LastIndex(relPath, "/")+1:])
	return strings.HasPrefix(base, "cv-") || reCoverStem.MatchString(base)
}

// reCoverStem matches "cover" as a whole hyphen-delimited word of the file
// name ("cover.pdf", "acme-cover.pdf", "024-acme-cover-jane.pdf"), not as part
// of another word such as "discover".
var reCoverStem = regexp.MustCompile(`(^|-)cover(-|\.pdf$)`)

// localPDFLink makes styled a file:// link to relPath under careerOpsPath, or
// returns it unchanged when the root is unknown or the path cannot be resolved.
func localPDFLink(careerOpsPath, relPath, styled string) string {
	if careerOpsPath == "" {
		return styled
	}
	joined := filepath.Join(careerOpsPath, filepath.FromSlash(relPath))
	absPath, err := filepath.Abs(joined)
	if err != nil {
		return styled
	}
	forward := filepath.ToSlash(absPath)
	if !strings.HasPrefix(forward, "/") {
		forward = "/" + forward // Windows: C:/... → /C:/...
	}
	return hyperlink("file://"+forward, styled)
}

func findInlineMatch(s string, codeStyle, boldStyle, linkStyle lipgloss.Style, careerOpsPath string) *inlineMatch {
	var best *inlineMatch
	consider := func(loc []int, rendered func() string) {
		if loc == nil || (best != nil && loc[0] >= best.start) {
			return
		}
		best = &inlineMatch{start: loc[0], end: loc[1], rendered: rendered()}
	}

	if loc := reInlineCode.FindStringIndex(s); loc != nil {
		consider(loc, func() string { return codeStyle.Render(s[loc[0]+1 : loc[1]-1]) })
	}
	if loc := reBold.FindStringIndex(s); loc != nil {
		consider(loc, func() string { return boldStyle.Render(s[loc[0]+2 : loc[1]-2]) })
	}
	if loc := reLink.FindStringIndex(s); loc != nil {
		consider(loc, func() string {
			sm := reLink.FindStringSubmatch(s[loc[0]:loc[1]])
			if len(sm) >= 3 {
				target := markdownLinkTarget(sm[2])
				if isLinkableLocalPDF(target) {
					return localPDFLink(careerOpsPath, target, linkStyle.Render(sm[1]))
				}
				return webHyperlink(target, linkStyle.Render(sm[1]))
			}
			return s[loc[0]:loc[1]]
		})
	}
	if loc := reBareURL.FindStringIndex(s); loc != nil {
		consider(loc, func() string {
			bare := s[loc[0]:loc[1]]
			return webHyperlink(bare, linkStyle.Render(bare))
		})
	}
	for _, loc := range reRelPDFPath.FindAllStringIndex(s, -1) {
		relPath := s[loc[0]:loc[1]]
		if !isLinkableLocalPDF(relPath) {
			continue
		}
		consider(loc, func() string { return localPDFLink(careerOpsPath, relPath, linkStyle.Render(relPath)) })
		break
	}
	return best
}

// OSC 8 hyperlinks: ESC ] 8 ; params ; URI BEL text ESC ] 8 ; ; BEL.
// Terminals that support them (iTerm2, WezTerm, kitty, VS Code, Windows
// Terminal, recent GNOME Terminal) make the text clickable; others ignore the
// sequence and show the text as before.
const osc8Close = "\x1b]8;;\x07"

const upperHex = "0123456789ABCDEF"

// reOSC8 matches one OSC 8 sequence, terminated by BEL or ST (pipeline.go's
// manifesto link uses ST). Group 2 is the URI; an empty URI closes the link.
var reOSC8 = regexp.MustCompile("\x1b\\]8;([^;\x07\x1b]*);([^\x07\x1b]*)(?:\x07|\x1b\\\\)")

// hyperlink wraps already-styled text in an OSC 8 hyperlink to target. When
// the target cannot be carried safely it returns styled unchanged, so the text
// still renders, just not as a link.
func hyperlink(target, styled string) string {
	uri, ok := osc8URI(target)
	if !ok {
		return styled
	}
	return "\x1b]8;;" + uri + "\x07" + styled + osc8Close
}

// webHyperlink links styled to rawURL only when rawURL is an absolute http(s)
// URL. Report text is derived from job postings, which are untrusted input, so
// a markdown link to javascript:, file:, data: or a relative path stays plain.
func webHyperlink(rawURL, styled string) string {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return styled
	}
	return hyperlink(rawURL, styled)
}

// markdownLinkTarget extracts the destination from a markdown link's (...)
// part, dropping an optional title (`[x](https://a "Title")`) and the angle
// brackets of `[x](<https://a>)`.
func markdownLinkTarget(dest string) string {
	dest = strings.TrimSpace(dest)
	if strings.HasPrefix(dest, "<") {
		if end := strings.IndexByte(dest, '>'); end > 0 {
			return dest[1:end]
		}
	}
	if fields := strings.Fields(dest); len(fields) > 0 {
		return fields[0]
	}
	return ""
}

// osc8URI makes target safe to embed in an OSC 8 sequence. Any control
// character (C0, DEL, C1) rejects the target outright: ESC or BEL would end
// the sequence early and let the rest of the URL reach the terminal as
// commands (see sanitizeFlash, #4027). The OSC 8 spec limits URIs to bytes
// 32-126, so spaces and non-ASCII bytes are percent-encoded rather than
// dropped, which keeps file:// links to paths like "My Drive" working.
func osc8URI(target string) (string, bool) {
	if target == "" || !utf8.ValidString(target) {
		return "", false
	}
	var b strings.Builder
	for _, r := range target {
		switch {
		case r < 0x20, r == 0x7f, r >= 0x80 && r <= 0x9f:
			return "", false
		case r == ' ' || r > 0x7e:
			for _, c := range []byte(string(r)) {
				b.WriteByte('%')
				b.WriteByte(upperHex[c>>4])
				b.WriteByte(upperHex[c&0x0f])
			}
		default:
			b.WriteRune(r)
		}
	}
	return b.String(), true
}

// balanceHyperlinks makes every rendered line carry its own complete OSC 8
// hyperlinks. ansi.Wrap keeps a link's opening and closing sequences where
// they were, so a URL wrapped over three lines opens on the first and closes
// on the last. The viewer draws and scrolls lines independently, so when the
// first line is scrolled off the rest is not clickable, and when the last is
// off the link never closes and the footer becomes part of it. This closes an
// open link at the end of each line and reopens it at the start of the next.
// Lines that are already balanced (lipgloss tables do this) are unchanged.
func balanceHyperlinks(lines []string) []string {
	out := make([]string, len(lines))
	open := "" // opening sequence of the link still active at end of line
	for i, line := range lines {
		carried := open
		for _, sm := range reOSC8.FindAllStringSubmatch(line, -1) {
			if sm[2] == "" {
				open = ""
			} else {
				open = sm[0]
			}
		}
		if carried != "" {
			line = carried + line
		}
		if open != "" {
			line += osc8Close
		}
		out[i] = line
	}
	return out
}

// reSGR matches one SGR (colour / bold / underline) sequence.
var reSGR = regexp.MustCompile("\x1b\\[([0-9;:]*)m")

// balanceStyles makes every rendered line carry the SGR styles still active
// from the lines above it. ansi.Wrap leaves a bold or coloured span's opening
// sequence on the first line it wraps, so when that line is scrolled out of
// view the continuation drew unstyled; the viewer draws lines independently.
// Each line starts with the active sequences and ends with a reset when any
// are still open, so scrolling cannot cut a style from its text or leak it
// into the footer. Lines that are already balanced are unchanged.
func balanceStyles(lines []string) []string {
	out := make([]string, len(lines))
	var active []string // SGR sequences in force since the last reset
	for i, line := range lines {
		prefix := strings.Join(active, "")
		for _, sm := range reSGR.FindAllStringSubmatch(line, -1) {
			if sm[1] == "" || sm[1] == "0" {
				active = active[:0]
			} else {
				active = append(active, sm[0])
			}
		}
		if prefix != "" {
			line = prefix + line
		}
		if len(active) > 0 {
			line += "\x1b[m"
		}
		out[i] = line
	}
	return out
}

func (m ViewerModel) styleLine(line string) string {
	trimmed := strings.TrimSpace(line)
	w := m.width - 6
	if w < 10 {
		w = 10
	}

	if strings.HasPrefix(trimmed, "# ") && !strings.HasPrefix(trimmed, "## ") {
		content := strings.TrimPrefix(trimmed, "# ")
		return lipgloss.NewStyle().Bold(true).Foreground(m.theme.Blue).Width(w).Render("  " + content)
	}
	if strings.HasPrefix(trimmed, "## ") && !strings.HasPrefix(trimmed, "### ") {
		content := strings.TrimPrefix(trimmed, "## ")
		return lipgloss.NewStyle().Bold(true).Foreground(m.theme.Mauve).Width(w).Render("  " + content)
	}
	if strings.HasPrefix(trimmed, "### ") && !strings.HasPrefix(trimmed, "#### ") {
		content := strings.TrimPrefix(trimmed, "### ")
		return lipgloss.NewStyle().Bold(true).Foreground(m.theme.Sky).Width(w).Render("  " + content)
	}
	if strings.HasPrefix(trimmed, "#### ") && !strings.HasPrefix(trimmed, "##### ") {
		content := strings.TrimPrefix(trimmed, "#### ")
		return lipgloss.NewStyle().Bold(true).Foreground(m.theme.Subtext).Width(w).Render("    " + content)
	}
	if strings.HasPrefix(trimmed, "##### ") && !strings.HasPrefix(trimmed, "###### ") {
		content := strings.TrimPrefix(trimmed, "##### ")
		return lipgloss.NewStyle().Bold(true).Foreground(m.theme.Overlay).Width(w).Render("      " + content)
	}
	if strings.HasPrefix(trimmed, "###### ") {
		content := strings.TrimPrefix(trimmed, "###### ")
		return lipgloss.NewStyle().Bold(true).Foreground(m.theme.Overlay).Width(w).Render("        " + content)
	}
	if trimmed == "---" || trimmed == "***" {
		return lipgloss.NewStyle().Foreground(m.theme.Overlay).Width(w).Render(strings.Repeat("─", w))
	}
	if strings.HasPrefix(trimmed, "> ") {
		content := strings.TrimPrefix(trimmed, "> ")
		border := lipgloss.NewStyle().Foreground(m.theme.Overlay).Render("▎ ")
		rendered := m.renderInlineElementsAs(content, m.theme.Subtext)
		wrapped := strings.Split(ansi.Wrap(rendered, w-2, ""), "\n")
		result := make([]string, 0, len(wrapped))
		for i, line := range wrapped {
			if i == 0 {
				result = append(result, border+line)
			} else {
				result = append(result, strings.Repeat(" ", ansi.StringWidth(border))+line)
			}
		}
		return strings.Join(result, "\n")
	}
	if strings.HasPrefix(trimmed, "**") && strings.Contains(trimmed, ":**") {
		styled := m.renderInlineElements(line)
		return ansi.Wrap(styled, w, "")
	}
	if strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "* ") {
		content := trimmed[2:]
		marker := lipgloss.NewStyle().Foreground(m.theme.Blue).Render("• ")
		return m.renderListItem(marker, content, w)
	}
	if reListNumber.MatchString(trimmed) {
		sm := reListNumber.FindStringSubmatch(trimmed)
		if len(sm) >= 3 {
			marker := lipgloss.NewStyle().Foreground(m.theme.Blue).Render(sm[1])
			return m.renderListItem(marker, sm[2], w)
		}
	}

	styled := m.renderInlineElementsAs(trimmed, m.theme.Subtext)
	return ansi.Wrap(styled, w, "")
}

func (m ViewerModel) renderListItem(marker, content string, width int) string {
	markerWidth := ansi.StringWidth(marker)
	textWidth := width - markerWidth
	if textWidth < 10 {
		textWidth = 10
	}
	styled := m.renderInlineElementsAs(content, m.theme.Text)
	lines := strings.Split(ansi.Wrap(styled, textWidth, ""), "\n")
	result := make([]string, 0, len(lines))
	for i, line := range lines {
		if i == 0 {
			result = append(result, marker+line)
		} else {
			result = append(result, strings.Repeat(" ", markerWidth)+line)
		}
	}
	return strings.Join(result, "\n")
}

func (m ViewerModel) renderFooter() string {
	style := lipgloss.NewStyle().
		Foreground(m.theme.Subtext).
		Background(m.theme.Surface).
		Padding(0, 1)

	budget := m.width - 2
	if budget < 1 {
		budget = 1
	}

	if m.flash != "" {
		return oneLine(m.width, style.Foreground(m.theme.Yellow), fitPlain(budget, sanitizeFlash(m.flash)))
	}

	keyStyle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Text)
	descStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)
	piece := func(key, desc string, pin bool) helpPiece {
		return helpPiece{text: keyStyle.Render(key) + descStyle.Render(desc), pin: pin}
	}

	if m.statusPicker {
		return oneLine(m.width, style, joinHelp(budget, []helpPiece{
			piece("↑/↓/j/k", i18n.Current.HelpNav, false),
			piece("Enter", i18n.Current.HelpConfirm, false),
			piece("Esc/q", i18n.Current.HelpCancel, true),
		}, "", ""))
	}

	pieces := []helpPiece{
		piece("↑↓", i18n.Current.HelpScroll, false),
		piece("PgUp/Dn", i18n.Current.HelpPage, false),
		piece("g/G", i18n.Current.HelpTopEnd, false),
		piece("c", i18n.Current.HelpChange, false),
	}
	if hint := m.openURLHint(keyStyle, descStyle); hint != "" {
		pieces = append(pieces, helpPiece{text: hint})
	}
	pieces = append(pieces,
		piece("t", i18n.Current.HelpLanguage, false),
		piece("Esc", i18n.Current.HelpBack, true),
	)
	if m.coverLetterPath != "" {
		pieces = append(pieces, helpPiece{text: "  " + keyStyle.Render("L") + descStyle.Render(i18n.Current.HelpCoverLetter)})
	}

	return oneLine(m.width, style, joinHelp(budget, pieces, "", ""))
}

// openURLHint shows the `o` shortcut only when the report has a posting URL.
func (m ViewerModel) openURLHint(keyStyle, descStyle lipgloss.Style) string {
	if m.jobURL == "" {
		return ""
	}
	return keyStyle.Render("o") + descStyle.Render(i18n.Current.HelpOpenURL)
}

func (m ViewerModel) handleStatusPicker(msg tea.KeyMsg) (ViewerModel, tea.Cmd) {
	switch msg.String() {
	case "esc", "q":
		m.statusPicker = false
		m.clampScrollOffset()
		return m, nil

	case "down", "j":
		m.statusCursor++
		if m.statusCursor >= len(m.currentStatusPairs()) {
			m.statusCursor = len(m.currentStatusPairs()) - 1
		}

	case "up", "k":
		m.statusCursor--
		if m.statusCursor < 0 {
			m.statusCursor = 0
		}

	case "enter":
		m.statusPicker = false
		m.clampScrollOffset()
		pairs := m.currentStatusPairs()
		if len(pairs) == 0 || m.statusCursor < 0 || m.statusCursor >= len(pairs) {
			return m, nil
		}
		newStatus := pairs[m.statusCursor].Canonical
		return m, func() tea.Msg {
			return ViewerUpdateStatusMsg{
				App:       m.app,
				NewStatus: newStatus,
			}
		}
	}
	return m, nil
}

func (m ViewerModel) overlayStatusPicker(body string) string {
	bodyLines := strings.Split(body, "\n")

	pickerWidth := 30
	padStyle := lipgloss.NewStyle().Padding(0, 2)
	borderStyle := lipgloss.NewStyle().
		Foreground(m.theme.Blue).
		Bold(true)

	var picker []string
	picker = append(picker, padStyle.Render(borderStyle.Render(i18n.Current.PickerChangeStatus)))

	for i, pair := range m.currentStatusPairs() {
		style := lipgloss.NewStyle().Foreground(m.theme.Text).Width(pickerWidth)
		if i == m.statusCursor {
			style = style.Background(m.theme.Overlay).Bold(true)
		}
		prefix := "  "
		if i == m.statusCursor {
			prefix = " >"
		}
		picker = append(picker, padStyle.Render(prefix+style.Render(pair.Display)))
	}

	bodyLines = append(bodyLines, picker...)
	return strings.Join(bodyLines, "\n")
}

// currentStatusPairs resolves the status-change picker options for the
// application currently open in the viewer, so the picker leads with this
// row's own status (see getStatusPairs).
func (m ViewerModel) currentStatusPairs() []StatusPair {
	return getStatusPairs(data.NormalizeStatus(m.app.Status))
}

// UpdateAppStatus updates the status of the current application inside the viewer model.
func (m *ViewerModel) UpdateAppStatus(newStatus string) {
	m.app.Status = newStatus
}
