package screens

import (
	"fmt"
	"math"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/santifer/career-ops/dashboard/internal/data"
	"github.com/santifer/career-ops/dashboard/internal/i18n"
	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

// StatsClosedMsg is emitted when the stats screen is dismissed.
type StatsClosedMsg struct{}

// StatsModel implements the dimension-breakdown analytics screen (archetype,
// work mode, location, pay histogram, score tier pie chart, and automated insights),
// complementing the funnel/rate-focused Progress screen with high-signal visual charts.
type StatsModel struct {
	metrics      model.StatsMetrics
	evaluated    int
	scrollOffset int
	width        int
	height       int
	theme        theme.Theme
}

// NewStatsModel creates a new stats screen.
func NewStatsModel(t theme.Theme, metrics model.StatsMetrics, evaluated, width, height int) StatsModel {
	return StatsModel{
		metrics:   metrics,
		evaluated: evaluated,
		width:     width,
		height:    height,
		theme:     t,
	}
}

// Init implements tea.Model.
func (m StatsModel) Init() tea.Cmd {
	return nil
}

const (
	// twoColumnMinWidth is the terminal width at which renderBody switches from a
	// single stacked column to two side-by-side columns. It has to clear the
	// widest fixed-content panel: the pie chart's 17-column disc, its 4-column
	// gap and its legend come to 55 columns that nothing can shrink, and the
	// right column is only m.width/2-2 wide. At 110 the layout engaged four
	// columns before that fit, and the pie wrapped into the panel below it.
	twoColumnMinWidth = 114

	// panelPadW is the horizontal padding every stats panel adds around its rows
	// (Padding(0, 2), so two columns on each side).
	panelPadW = 4

	// Fixed cell widths, named so the bar budget and the lipgloss.Width call that
	// renders the cell cannot drift apart — that drift is what let the rows
	// overflow in the first place.
	archetypeCountW = 10 // "%4d (%.0f%%)"
	archetypeScoreW = 10 // "★ %.1f/5"
	labelCountW     = 18 // work-mode and location label cell
	payLabelW       = 16 // salary band label cell
	barGapW         = 1  // single space either side of an archetype bar

	// minReadableBarW is the point below which an archetype bar stops conveying
	// proportion, so the label cell gives up its width instead.
	minReadableBarW = 8
)

// Resize updates dimensions and clamps scrollOffset to the resized viewport.
func (m *StatsModel) Resize(width, height int) {
	m.width = width
	m.height = height
	m.clampScroll()
}

func (m StatsModel) availHeight() int {
	avail := m.height - 4 // header + help + padding
	if avail < 3 {
		return 3
	}
	return avail
}

func (m StatsModel) maxScrollOffset(body string) int {
	contentLines := strings.Count(body, "\n") + 1
	maxOffset := contentLines - m.availHeight()
	if maxOffset < 0 {
		return 0
	}
	return maxOffset
}

func (m *StatsModel) clampScroll() {
	if m.scrollOffset < 0 {
		m.scrollOffset = 0
		return
	}
	if maxOffset := m.maxScrollOffset(m.renderBody()); m.scrollOffset > maxOffset {
		m.scrollOffset = maxOffset
	}
}

// contentWidth returns the number of columns a single panel may occupy. Above
// twoColumnMinWidth renderBody places each panel inside a box roughly half the
// terminal wide, so a panel that sizes itself off m.width overflows that box
// and is wrapped by lipgloss — losing its indent in the process.
func (m StatsModel) contentWidth() int {
	if m.width >= twoColumnMinWidth {
		return m.width/2 - 2
	}
	return m.width
}

// rightColumnWidth returns the width of the second column of the two-column
// layout, which renderBody gives whatever contentWidth leaves over.
func (m StatsModel) rightColumnWidth() int {
	if m.width >= twoColumnMinWidth {
		return m.width - m.contentWidth() - 4
	}
	return m.width
}

// barWidth returns the bar column for a panel row whose other cells occupy
// fixedCells columns: the preferred width, clamped to what the panel column
// has left, and floored at one glyph so a tight column yields a short chart
// rather than no chart. Without the clamp a row came out wider than the box
// holding it and lipgloss wrapped it, dropping the panel's indent.
func (m StatsModel) barWidth(avail, fixedCells int) int {
	preferred := 25
	if avail < 90 {
		preferred = 15
	}
	return max(1, min(preferred, avail-panelPadW-fixedCells))
}

// countCells renders each row's trailing count cell and returns them with the
// widest, so the variable-width count column can be budgeted before the bar.
func countCells(stats []model.LabelCountStat, format string) ([]string, int) {
	cells := make([]string, len(stats))
	widest := 0
	for i, s := range stats {
		cells[i] = fmt.Sprintf(format, s.Count, s.Pct)
		widest = max(widest, lipgloss.Width(cells[i]))
	}
	return cells, widest
}

// Update processes navigation and input events for the stats analytics dashboard.
func (m StatsModel) Update(msg tea.Msg) (StatsModel, tea.Cmd) {
	switch keyEvent := msg.(type) {
	case tea.KeyMsg:
		switch keyEvent.String() {
		case "q", "esc":
			return m, func() tea.Msg { return StatsClosedMsg{} }
		case "t", "T":
			return m, nil // Toggle handled at app level
		case "j", "down":
			m.scrollOffset = m.scrollOffset + 1
		case "k", "up":
			m.scrollOffset = max(0, m.scrollOffset-1)
		case "pgdown", "ctrl+d":
			m.scrollOffset += m.height / 2
		case "pgup", "ctrl+u":
			m.scrollOffset = max(0, m.scrollOffset-m.height/2)
		case "g", "home":
			m.scrollOffset = 0
		case "G", "end":
			m.scrollOffset = m.maxScrollOffset(m.renderBody())
		} // end inner key switch
		m.clampScroll()
	case tea.WindowSizeMsg:
		m.width, m.height = keyEvent.Width, keyEvent.Height
		m.clampScroll()
	} // end outer msg switch
	return m, nil
}

// renderBody builds the full untruncated body string used both by View (for
// display after slicing) and by Update (to measure true content height for
// scroll clamping). Keeping it separate prevents Update from measuring the
// already-truncated View output, which previously capped maxOffset at ~2.
func (m StatsModel) renderBody() string {
	insights := m.renderInsights()
	archetypes := m.renderArchetypeChart()
	// showQualityBadge=true for the Fit Quality pie (score metric belongs there),
	// false for Seniority Mix (the badge would be semantically meaningless).
	pieChart := m.renderPieChart(i18n.Current.FitQualityDistribution, i18n.Current.QualityBreakdown, m.metrics.ScoreTiers,
		scoreTierColors(m.theme, m.metrics.ScoreTiers), true)
	seniorityPieChart := m.renderPieChart(i18n.Current.SeniorityMix, i18n.Current.SeniorityMix, m.metrics.SeniorityMix, []lipgloss.Color{
		m.theme.Mauve,
		m.theme.Peach,
		m.theme.Sky,
		m.theme.Green,
		m.theme.Yellow,
		m.theme.Red,
	}, false)
	modeStats := make([]model.LabelCountStat, len(m.metrics.WorkModes))
	for i, s := range m.metrics.WorkModes {
		s.Label = i18n.Current.WorkModeLabel(s.Label)
		modeStats[i] = s
	}
	workModes := m.renderLabelCountTable(i18n.Current.WorkModeTitle, modeStats)
	locations := m.renderLabelCountTable(i18n.Current.LocationTitle, m.metrics.Locations)
	pay := m.renderPay()

	if m.width >= twoColumnMinWidth {
		leftColWidth := m.contentWidth()
		rightColWidth := m.rightColumnWidth()

		leftCol := lipgloss.NewStyle().Width(leftColWidth).Render(
			lipgloss.JoinVertical(lipgloss.Left,
				insights,
				"",
				archetypes,
				"",
				workModes,
				"",
				locations,
			),
		)

		rightCol := lipgloss.NewStyle().Width(rightColWidth).Render(
			lipgloss.JoinVertical(lipgloss.Left,
				pieChart,
				"",
				seniorityPieChart,
				"",
				pay,
			),
		)

		return lipgloss.JoinVertical(lipgloss.Left,
			"",
			lipgloss.JoinHorizontal(lipgloss.Top, leftCol, "  ", rightCol),
			"",
		)
	}
	// Single-column stacked layout on smaller terminals
	return lipgloss.JoinVertical(lipgloss.Left,
		"",
		insights,
		"",
		pieChart,
		"",
		seniorityPieChart,
		"",
		archetypes,
		"",
		workModes,
		"",
		locations,
		"",
		pay,
		"",
	)
}

// View renders the stats screen.
func (m StatsModel) View() string {
	header := m.renderHeader()
	help := m.renderHelp()
	body := m.renderBody()

	bodyLines := strings.Split(body, "\n")
	availHeight := m.availHeight()
	maxOffset := len(bodyLines) - availHeight
	if maxOffset < 0 {
		maxOffset = 0
	}
	offset := m.scrollOffset
	if offset > maxOffset {
		offset = maxOffset
	}
	if offset < 0 {
		offset = 0
	}
	if offset > 0 {
		bodyLines = bodyLines[offset:]
	}
	if len(bodyLines) > availHeight {
		bodyLines = bodyLines[:availHeight]
	}

	body = strings.Join(bodyLines, "\n")

	return lipgloss.JoinVertical(lipgloss.Left, header, body, help)
}

func (m StatsModel) renderHeader() string {
	style := lipgloss.NewStyle().
		Bold(true).
		Foreground(m.theme.Text).
		Background(m.theme.Surface).
		Padding(0, 2)

	title := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Mauve).Render("📊 " + i18n.Current.StatsTitle)
	right := lipgloss.NewStyle().Foreground(m.theme.Subtext)
	info := right.Render(fmt.Sprintf(i18n.Current.StatsSummary, m.evaluated, len(m.metrics.Archetypes)))
	return oneLine(m.width, style, fitTitleBar(m.width, title, info))
}

func (m StatsModel) renderInsights() string {
	insightsList := data.GenerateInsights(m.metrics)
	if len(insightsList) == 0 {
		return ""
	}
	padStyle := lipgloss.NewStyle().Padding(0, 2)
	sectionTitle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Yellow).Render("💡 " + i18n.Current.StatsStrategicInsights)

	boxW := m.width - 6
	if m.width >= twoColumnMinWidth {
		boxW = m.contentWidth() - 4
	}

	boxStyle := lipgloss.NewStyle().
		Border(lipgloss.RoundedBorder()).
		BorderForeground(m.theme.Overlay).
		Padding(0, 1).
		Width(boxW)

	var bulletLines []string
	bulletLines = append(bulletLines, sectionTitle)
	for _, ins := range insightsList {
		bullet := lipgloss.NewStyle().Foreground(m.theme.Sky).Render("• ")
		text := lipgloss.NewStyle().Foreground(m.theme.Text).Render(ins)
		bulletLines = append(bulletLines, bullet+text)
	}

	return padStyle.Render(boxStyle.Render(strings.Join(bulletLines, "\n")))
}

// scoreTierColors returns one colour per tier in tiers, chosen by the tier's
// label. The palette was positional, but ScoreTiers omits empty tiers, so with
// only Viable and Below Bar present the Viable wedge took Elite's green and
// Below Bar took Strong's blue; the yellow and red that say "weak fit" never
// appeared. An unknown label gets the neutral Mauve.
func scoreTierColors(t theme.Theme, tiers []model.LabelCountStat) []lipgloss.Color {
	palette := []lipgloss.Color{t.Green, t.Sky, t.Yellow, t.Peach, t.Red} // in data.ScoreTierLabels order
	byLabel := make(map[string]lipgloss.Color, len(data.ScoreTierLabels))
	for i, label := range data.ScoreTierLabels {
		if i < len(palette) {
			byLabel[label] = palette[i]
		}
	}
	colors := make([]lipgloss.Color, len(tiers))
	for i, tier := range tiers {
		if c, ok := byLabel[tier.Label]; ok {
			colors[i] = c
		} else {
			colors[i] = t.Mauve
		}
	}
	return colors
}

// renderPieChart draws a high-definition radial terminal pie chart with aspect ratio correction and legend.
// showQualityBadge controls whether the ">=4.0 quality bar" summary badge is appended to the legend;
// it should be true only for the Fit Quality Distribution chart (where the metric is meaningful)
// and false for the Seniority Mix chart (where it would be semantically out of place).
func (m StatsModel) renderPieChart(title, legendHeading string, stats []model.LabelCountStat, sliceColors []lipgloss.Color, showQualityBadge bool) string {
	padStyle := lipgloss.NewStyle().Padding(0, 2)
	sectionTitle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Mauve).Render(i18n.PieChartSectionTitle(title))
	dimStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)

	if len(stats) == 0 {
		return padStyle.Render(sectionTitle + "\n" + dimStyle.Render(i18n.Current.NoData))
	}

	totalCount := 0
	for _, s := range stats {
		totalCount += s.Count
	}
	if totalCount == 0 {
		return padStyle.Render(sectionTitle + "\n" + dimStyle.Render(i18n.Current.NoData))
	}

	// Calculate cumulative boundaries [0.0 ... 1.0]
	cumFractions := make([]float64, len(stats))
	cum := 0.0
	for i, s := range stats {
		cum += float64(s.Count) / float64(totalCount)
		cumFractions[i] = cum
	}

	// Draw radial pie chart: Radius = 4 (Grid height = 9, width = 17)
	radius := 4
	var pieLines []string
	for y := -radius; y <= radius; y++ {
		var row strings.Builder
		for x := -2 * radius; x <= 2*radius; x++ {
			nx := float64(x) / 2.0 // correct for 2:1 character aspect ratio
			ny := float64(y)
			dist := math.Sqrt(nx*nx + ny*ny)

			if dist <= float64(radius)+0.2 {
				// Clockwise angle starting from top (12 o'clock)
				angle := math.Atan2(nx, -ny)
				if angle < 0 {
					angle += 2 * math.Pi
				}
				frac := angle / (2 * math.Pi)

				sliceIdx := 0
				for idx, cf := range cumFractions {
					if frac <= cf || idx == len(cumFractions)-1 {
						sliceIdx = idx
						break
					}
				}

				color := m.theme.Text
				if sliceIdx < len(sliceColors) {
					color = sliceColors[sliceIdx]
				}

				char := "█"
				if dist > float64(radius)-0.3 {
					char = "▓"
				}
				row.WriteString(lipgloss.NewStyle().Foreground(color).Render(char))
			} else {
				row.WriteString(" ")
			}
		}
		pieLines = append(pieLines, row.String())
	}

	// Build Legend lines
	var legendLines []string
	legendLines = append(legendLines, lipgloss.NewStyle().Bold(true).Foreground(m.theme.Text).Render(legendHeading))
	for i, s := range stats {
		color := m.theme.Text
		if i < len(sliceColors) {
			color = sliceColors[i]
		}
		bullet := lipgloss.NewStyle().Foreground(color).Render("● ")
		label := i18n.Current.SeniorityLabel(s.Label)
		lbl := lipgloss.NewStyle().Foreground(m.theme.Text).Width(18).Render(label)
		cnt := lipgloss.NewStyle().Foreground(m.theme.Subtext).Render(fmt.Sprintf("%4d (%2.0f%%)", s.Count, s.Pct))
		legendLines = append(legendLines, bullet+lbl+cnt)
	}

	if showQualityBadge && m.metrics.QualityBarPct > 0 {
		summaryBadge := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Green).
			Render(fmt.Sprintf(i18n.Current.MeetQualityBar, m.metrics.QualityBarPct))
		legendLines = append(legendLines, "", summaryBadge)
	}

	// Combine Pie and Legend side by side
	pieBlock := strings.Join(pieLines, "\n")
	legendBlock := strings.Join(legendLines, "\n")

	chartWithLegend := lipgloss.JoinHorizontal(lipgloss.Center, pieBlock, "    ", legendBlock)

	return padStyle.Render(lipgloss.JoinVertical(lipgloss.Left, sectionTitle, "", chartWithLegend))
}

func (m StatsModel) renderArchetypeChart() string {
	padStyle := lipgloss.NewStyle().Padding(0, 2)
	sectionTitle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Sky)
	dimStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)

	var lines []string
	lines = append(lines, padStyle.Render(sectionTitle.Render(i18n.Current.ArchetypeTitle)))

	if len(m.metrics.Archetypes) == 0 {
		lines = append(lines, padStyle.Render(dimStyle.Render(i18n.Current.NoData)))
		return strings.Join(lines, "\n")
	}

	// Size against the panel column, not the terminal: in the two-column
	// layout this panel is rendered into a box half the terminal wide.
	avail := m.contentWidth()

	// The count cell overflows its nominal width once a share rounds to 100%
	// (a single archetype, or one that dominates), so measure it rather than
	// assuming — an over-full cell wraps and takes the row with it.
	maxCount := 0
	counts := make([]string, len(m.metrics.Archetypes))
	countW := archetypeCountW
	for i, a := range m.metrics.Archetypes {
		maxCount = max(maxCount, a.Count)
		counts[i] = fmt.Sprintf("%4d (%.0f%%)", a.Count, a.Pct)
		countW = max(countW, lipgloss.Width(counts[i]))
	}

	fixedCells := func(labelW int) int {
		return labelW + countW + 2*barGapW + archetypeScoreW
	}

	// Prefer the wide label cell, but fall back to the narrow one when the panel
	// is too tight to leave a readable bar beside it.
	labelW := 26
	if m.width < 90 || m.barWidth(avail, fixedCells(26)) < minReadableBarW {
		labelW = 20
	}
	barMaxW := m.barWidth(avail, fixedCells(labelW))

	for i, a := range m.metrics.Archetypes {
		label := ansi.Truncate(a.Label, labelW-1, "…")

		barW := 0
		if maxCount > 0 {
			barW = a.Count * barMaxW / maxCount
		}
		if barW < 1 && a.Count > 0 {
			barW = 1
		}

		color := m.scoreColor(a.AvgScore)
		barStyle := lipgloss.NewStyle().Foreground(color)
		labelStyle := lipgloss.NewStyle().Foreground(m.theme.Text).Width(labelW)
		countStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext).Width(countW)
		scoreStyle := lipgloss.NewStyle().Bold(true).Foreground(color).Width(archetypeScoreW).Align(lipgloss.Right)

		bar := barStyle.Render(strings.Repeat("█", barW))
		lbl := labelStyle.Render(label)
		countStr := countStyle.Render(counts[i])

		scoreStr := "-"
		if a.AvgScore > 0 {
			scoreStr = fmt.Sprintf("★ %.1f/5", a.AvgScore)
		}
		score := scoreStyle.Render(scoreStr)

		lines = append(lines, padStyle.Render(lbl+countStr+" "+bar+" "+score))
	}

	return strings.Join(lines, "\n")
}

func (m StatsModel) renderLabelCountTable(title string, stats []model.LabelCountStat) string {
	padStyle := lipgloss.NewStyle().Padding(0, 2)
	sectionTitle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Sky)
	dimStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)

	var lines []string
	lines = append(lines, padStyle.Render(sectionTitle.Render(title)))

	if len(stats) == 0 {
		lines = append(lines, padStyle.Render(dimStyle.Render(i18n.Current.NoData)))
		return strings.Join(lines, "\n")
	}

	maxCount := 0
	for _, s := range stats {
		if s.Count > maxCount {
			maxCount = s.Count
		}
	}

	// The count cell is variable-width, so measure it before budgeting the bar.
	counts, countW := countCells(stats, "  %d (%.0f%%)")
	barMaxW := m.barWidth(m.contentWidth(), labelCountW+countW)

	barColors := []lipgloss.Color{
		m.theme.Green,
		m.theme.Blue,
		m.theme.Yellow,
		m.theme.Peach,
		m.theme.Mauve,
		m.theme.Sky,
		m.theme.Red,
		m.theme.Text,
	}

	for i, s := range stats {
		barW := 0
		if maxCount > 0 {
			barW = s.Count * barMaxW / maxCount
		}
		if barW < 1 && s.Count > 0 {
			barW = 1
		}

		color := m.theme.Text
		if i < len(barColors) {
			color = barColors[i]
		}

		label := ansi.Truncate(s.Label, labelCountW-1, "…")

		barStyle := lipgloss.NewStyle().Foreground(color)
		labelStyle := lipgloss.NewStyle().Foreground(m.theme.Text).Width(labelCountW)
		countStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)

		bar := barStyle.Render(strings.Repeat("█", barW))
		lbl := labelStyle.Render(label)
		count := countStyle.Render(counts[i])

		lines = append(lines, padStyle.Render(lbl+bar+count))
	}

	return strings.Join(lines, "\n")
}

func (m StatsModel) renderPay() string {
	padStyle := lipgloss.NewStyle().Padding(0, 2)
	sectionTitle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Sky)
	dimStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)

	var lines []string
	lines = append(lines, padStyle.Render(sectionTitle.Render("💰 "+i18n.Current.PayTitle)))

	if m.metrics.Pay.Count == 0 {
		lines = append(lines, padStyle.Render(dimStyle.Render(i18n.Current.NoData)))
		return strings.Join(lines, "\n")
	}

	// 1. Summary KPIs
	labelStyle := lipgloss.NewStyle().Foreground(m.theme.Text)
	valueStyle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Green)
	sepStyle := lipgloss.NewStyle().Foreground(m.theme.Overlay)
	sep := sepStyle.Render("  |  ")

	stats := labelStyle.Render(i18n.Current.PayAvg) +
		valueStyle.Render(formatMoney(m.metrics.Pay.AvgPayMax)) +
		sep +
		labelStyle.Render(i18n.Current.PayMedian) +
		valueStyle.Render(formatMoney(m.metrics.Pay.MedianPayMax)) +
		sep +
		labelStyle.Render(i18n.Current.PayMax) +
		valueStyle.Render(formatMoney(m.metrics.Pay.MaxPayMax))
	lines = append(lines, padStyle.Render(stats))

	info := dimStyle.Render(
		i18n.Current.PayCount + fmt.Sprintf("%d", m.metrics.Pay.Count) +
			"  (" + fmt.Sprintf(i18n.Current.PaySourceSplit, m.metrics.Pay.PostedCount, m.metrics.Pay.EstCount) + ")",
	)
	lines = append(lines, padStyle.Render(info))

	// 2. Salary Distribution Histogram
	if len(m.metrics.PayHistogram) > 0 {
		lines = append(lines, "")
		histTitle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Peach).Render(i18n.Current.SalaryBandDist)
		lines = append(lines, padStyle.Render(histTitle))

		maxHist := 0
		for _, b := range m.metrics.PayHistogram {
			if b.Count > maxHist {
				maxHist = b.Count
			}
		}

		// The count cell is variable-width, so measure it before budgeting the bar.
		counts, countW := countCells(m.metrics.PayHistogram, "  %2d (%.0f%%)")
		// This panel sits in the right-hand column, which gets whatever the left
		// one leaves over rather than the same width.
		barMaxW := m.barWidth(m.rightColumnWidth(), payLabelW+countW)

		for i, b := range m.metrics.PayHistogram {
			barW := 0
			if maxHist > 0 {
				barW = b.Count * barMaxW / maxHist
			}
			if barW < 1 && b.Count > 0 {
				barW = 1
			}

			barStyle := lipgloss.NewStyle().Foreground(m.theme.Green)
			labelStyle := lipgloss.NewStyle().Foreground(m.theme.Text).Width(payLabelW)
			countStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)

			bar := barStyle.Render(strings.Repeat("█", barW))
			lbl := labelStyle.Render(b.Label)
			cnt := countStyle.Render(counts[i])

			lines = append(lines, padStyle.Render(lbl+bar+cnt))
		}
	}

	return strings.Join(lines, "\n")
}

func formatMoney(v float64) string {
	if v >= 1000 {
		return fmt.Sprintf("$%.0fK", v/1000)
	}
	return fmt.Sprintf("$%.0f", v)
}

func (m StatsModel) renderHelp() string {
	style := lipgloss.NewStyle().
		Foreground(m.theme.Subtext).
		Background(m.theme.Surface).
		Padding(0, 1)

	keyStyle := lipgloss.NewStyle().Bold(true).Foreground(m.theme.Text)
	descStyle := lipgloss.NewStyle().Foreground(m.theme.Subtext)
	brandPlain := "career-ops by santifer.io"
	brand := lipgloss.NewStyle().Foreground(m.theme.Overlay).Render(brandPlain)
	budget := m.width - 2
	if budget < 1 {
		budget = 1
	}
	keys := joinHelp(budget, []helpPiece{
		{keyStyle.Render("↑↓") + descStyle.Render(i18n.Current.HelpScroll), false},
		{keyStyle.Render("PgUp/Dn") + descStyle.Render(i18n.Current.HelpPage), false},
		{keyStyle.Render("t") + descStyle.Render(i18n.Current.HelpLanguage), false},
		{keyStyle.Render("Esc") + descStyle.Render(i18n.Current.HelpBack), true},
	}, brandPlain, brand)
	return oneLine(m.width, style, keys)
}

// scoreColor returns a color based on the fit score value, matching
// ProgressModel.rateColor's traffic-light convention adapted to a 0-5 scale.
func (m StatsModel) scoreColor(score float64) lipgloss.Color {
	switch {
	case score >= 4.0:
		return m.theme.Green
	case score >= 3.5:
		return m.theme.Sky
	case score >= 3.0:
		return m.theme.Yellow
	case score > 0:
		return m.theme.Peach
	default:
		return m.theme.Subtext
	}
}
