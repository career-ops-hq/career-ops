package data

import (
	"fmt"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/santifer/career-ops/dashboard/internal/i18n"
	"github.com/santifer/career-ops/dashboard/internal/model"
)

// containsWord reports whether s contains word bounded by non-letter/non-digit runes,
// preventing short acronyms and stems ("pm", "ai", "intern", "head", "vp") from
// colliding inside unrelated words ("development", "internal", "headless", "mvp").
var noPluralWords = map[string]bool{"sr": true, "jr": true, "ai": true}

func containsWord(s, word string) bool {
	return wordIndex(s, word) >= 0
}

// wordIndex is the byte offset of the first containsWord match of word in s,
// or -1 when there is none.
func wordIndex(s, word string) int {
	if word == "" {
		return -1
	}
	for start := 0; start <= len(s)-len(word); {
		idx := strings.Index(s[start:], word)
		if idx < 0 {
			return -1
		}
		at := start + idx
		beforeOk := at == 0
		if !beforeOk {
			r, _ := utf8.DecodeLastRuneInString(s[:at])
			beforeOk = !unicode.IsLetter(r) && !unicode.IsDigit(r)
		}
		end := at + len(word)
		afterOk := end == len(s)
		if !afterOk {
			r, _ := utf8.DecodeRuneInString(s[end:])
			afterOk = !unicode.IsLetter(r) && !unicode.IsDigit(r)
			// A regular plural is the same word ("directors", "PMs", "VPs",
			// "heads of data"). Only a trailing "s" counts, so "headless" and
			// "mvps" still do not match "head" or "vp".
			// Seniority abbreviations ("sr", "jr") and "ai" take no plural: "SRS"
			// is a requirements spec, not "Sr".
			if !afterOk && r == 's' && !noPluralWords[word] {
				rest := s[end+1:]
				if rest == "" {
					afterOk = true
				} else {
					r2, _ := utf8.DecodeRuneInString(rest)
					afterOk = !unicode.IsLetter(r2) && !unicode.IsDigit(r2)
				}
			}
		}
		if beforeOk && afterOk {
			return at
		}
		_, size := utf8.DecodeRuneInString(s[at:])
		start = at + size
	}
	return -1
}

// CanonicalizeArchetype groups a report's archetype under one of the user's
// archetypes, the names LoadProfileArchetypes reads from modes/_profile.md.
// Evaluations detect against that table, so a report names one of them,
// sometimes as a hybrid ("X (primary) + Y") or in a shorter form. A hybrid
// goes to the archetype named first. A report archetype that matches none of
// them is "Other". With no archetypes in the profile, the report's own label
// is the group.
func CanonicalizeArchetype(raw string, archetypes []string) string {
	label := strings.TrimSpace(raw)
	r := strings.ToLower(label)
	if r == "" || r == "unknown" || r == "none" || r == "n/a" || r == "—" || r == "-" || strings.HasPrefix(r, "none ") {
		return "Unclassified"
	}
	if len(archetypes) == 0 {
		return label
	}
	best, bestAt := "", -1
	for _, name := range archetypes {
		at := wordIndex(r, strings.ToLower(name))
		if at >= 0 && (bestAt < 0 || at < bestAt || (at == bestAt && len(name) > len(best))) {
			best, bestAt = name, at
		}
	}
	if best != "" {
		return best
	}
	for _, name := range archetypes {
		if containsWord(strings.ToLower(name), r) {
			return name
		}
	}
	return "Other"
}

// isFalseCityState checks if extracted strings represent false positive location fragments.
func isFalseCityState(city, state string) bool {
	c := strings.ToLower(strings.TrimSpace(city))
	s := strings.ToUpper(strings.TrimSpace(state))
	if c == "req" || c == "job" || c == "id" || c == "user" || c == "applicant" ||
		strings.HasPrefix(c, "req") ||
		strings.Contains(c, "science") || strings.Contains(c, "department") ||
		strings.Contains(c, "faculty") || strings.Contains(c, "studies") ||
		(s == "ID" && (strings.EqualFold(c, "req") || strings.EqualFold(c, "job"))) {
		return true
	}
	return false
}

// titleCase returns a UTF-8 rune-aware title-cased version of s:
// each word is lowercased and its first rune is converted with unicode.ToUpper.
func titleCase(s string) string {
	words := strings.Fields(s)
	for i, w := range words {
		runes := []rune(strings.ToLower(w))
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		words[i] = string(runes)
	}
	return strings.Join(words, " ")
}

// regionAcronyms are location words written in capitals that must keep them
// wherever they appear. A region or city abbreviation is canonical after a
// comma or a dash too: "Remote, USA" title-cased to "Remote, Usa" (#8831).
var regionAcronyms = map[string]string{
	"usa": "USA", "uae": "UAE", "emea": "EMEA", "apac": "APAC", "latam": "LATAM",
	"nyc": "NYC",
}

// isNoiseLocation reports a value that names no place, the same strings the
// whole-label filter rejects.
func isNoiseLocation(p string) bool {
	switch strings.TrimSpace(p) {
	case "", "—", "-", "N/A":
		return true
	}
	return false
}

// canonicalWord applies the stable casing rule to one word of a location: a
// known acronym keeps its capitals, a two-letter word is upper-cased
// ("tx" -> "TX"), and anything else is title-cased.
func canonicalWord(word string) string {
	w := strings.TrimSpace(word)
	if canon, ok := regionAcronyms[strings.ToLower(w)]; ok {
		return canon
	}
	if len([]rune(w)) <= 2 {
		return strings.ToUpper(w)
	}
	return titleCase(w)
}

// canonicalPart cases one component of a location, which may itself hold two
// words of casing around a spaced dash ("TX - USA"). ok is false when a word of
// that component names no place, which rejects the location: "Berlin, TX -
// N/A" is not a location with a state.
func canonicalPart(part string) (string, bool) {
	p := strings.TrimSpace(part)
	if p == "" {
		return "", true
	}
	if !strings.Contains(p, " - ") {
		return canonicalWord(p), true
	}
	segments := strings.Split(p, " - ")
	for i, segment := range segments {
		if isNoiseLocation(segment) {
			return "", false
		}
		segments[i] = canonicalWord(segment)
	}
	return strings.Join(segments, " - "), true
}

// CanonicalizeLocation normalizes casing and eliminates noise strings from location data.
func CanonicalizeLocation(raw string) string {
	// One pass of whitespace normalization, so a non-breaking space around a
	// dash or between words is the ASCII space the rules below look for. A
	// value that skipped this stored "Remote, Tx - Usa" while the statistics
	// label, canonicalized again, showed "Remote, TX - USA" (#8831).
	loc := strings.Join(strings.Fields(raw), " ")
	if loc == "" || loc == "—" || loc == "-" || loc == "N/A" {
		return ""
	}

	parts := strings.Split(loc, ",")
	if len(parts) == 1 {
		// "Remote - USA" is one comma-free component but two words of casing.
		if strings.Contains(loc, " - ") {
			segments := strings.Split(loc, " - ")
			for i, segment := range segments {
				segments[i] = CanonicalizeLocation(segment)
				// A component the whole-label filter rejects rejects the
				// location: "Department of CS - USA" is not a place.
				if segments[i] == "" {
					return ""
				}
			}
			return strings.Join(segments, " - ")
		}
		c := strings.ToLower(strings.TrimSpace(parts[0]))
		if isFalseCityState(c, "") {
			return ""
		}
		switch c {
		case "berlin":
			return "Berlin"
		case "munich", "münchen":
			return "Munich"
		case "frankfurt":
			return "Frankfurt"
		case "hamburg":
			return "Hamburg"
		case "london":
			return "London"
		case "madrid":
			return "Madrid"
		case "barcelona":
			return "Barcelona"
		case "paris":
			return "Paris"
		case "amsterdam":
			return "Amsterdam"
		case "zurich", "zürich":
			return "Zurich"
		case "dublin":
			return "Dublin"
		case "vienna", "wien":
			return "Vienna"
		default:
			return canonicalWord(c)
		}
	} else if len(parts) == 2 {
		city := CanonicalizeLocation(parts[0])
		state := strings.TrimSpace(parts[1])
		if isFalseCityState(city, state) {
			return ""
		}
		if city == "" {
			return ""
		}
		// Trailing comma produces an empty state component (e.g. "Berlin,").
		// Return just the canonical city rather than appending a bare ", ".
		if state == "" {
			return city
		}
		canonicalState, ok := canonicalPart(state)
		if !ok {
			return ""
		}
		return city + ", " + canonicalState
	}

	// 3+ parts: normalize every component using the stable casing rule and filter false positives.
	var normalized []string
	for i, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed == "" {
			continue
		}
		if i == 0 {
			city := CanonicalizeLocation(trimmed)
			if city == "" {
				return ""
			}
			normalized = append(normalized, city)
		} else {
			canonical, ok := canonicalPart(trimmed)
			if !ok {
				return ""
			}
			normalized = append(normalized, canonical)
		}
	}
	if len(normalized) >= 2 && isFalseCityState(normalized[0], normalized[1]) {
		return ""
	}
	if len(normalized) == 0 {
		return ""
	}
	return strings.Join(normalized, ", ")
}

// ScoreTierLabels names the fit-quality tiers, best first. ComputeStatsMetrics
// emits ScoreTiers in this order but omits a tier with no applications, so a
// tier's position in ScoreTiers does not identify it; its label does. The
// stats screen colours each slice by label from this list.
var ScoreTierLabels = []string{
	"Elite (≥4.5)",
	"Strong (4.0-4.4)",
	"Viable (3.5-3.9)",
	"Moderate (3.0-3.4)",
	"Below Bar (<3.0)",
}

// ComputeStatsMetrics builds dimension-based breakdowns (archetype, work
// mode, location, pay, pay histogram, and insight captions) from parsed applications.
// archetypes are the user's, from LoadProfileArchetypes.
func ComputeStatsMetrics(apps []model.CareerApplication, archetypes []string) model.StatsMetrics {
	sm := model.StatsMetrics{}

	// 1. Archetype aggregation
	type archAcc struct {
		count      int
		scoreSum   float64
		scoreCount int
	}
	archAccs := make(map[string]*archAcc)
	archTotal := 0

	for _, app := range apps {
		label := strings.TrimSpace(app.Archetype)
		if label == "" {
			continue
		}
		canonical := CanonicalizeArchetype(label, archetypes)
		a, ok := archAccs[canonical]
		if !ok {
			a = &archAcc{}
			archAccs[canonical] = a
		}
		a.count++
		archTotal++
		if app.Score > 0 {
			a.scoreSum += app.Score
			a.scoreCount++
		}
	}

	for label, a := range archAccs {
		avg := 0.0
		if a.scoreCount > 0 {
			avg = a.scoreSum / float64(a.scoreCount)
		}
		sm.Archetypes = append(sm.Archetypes, model.ArchetypeStat{
			Label:    label,
			Count:    a.count,
			Pct:      safePct(a.count, archTotal),
			AvgScore: avg,
		})
	}
	sort.Slice(sm.Archetypes, func(i, j int) bool {
		if sm.Archetypes[i].Count != sm.Archetypes[j].Count {
			return sm.Archetypes[i].Count > sm.Archetypes[j].Count
		}
		return sm.Archetypes[i].Label < sm.Archetypes[j].Label
	})

	// 2. Work mode breakdown
	modeCounts := make(map[string]int)
	modeTotal := 0
	for _, app := range apps {
		mode := strings.TrimSpace(app.WorkMode)
		if mode == "" {
			continue
		}
		modeCounts[mode]++
		modeTotal++
	}
	sm.WorkModes = labelCountStats(modeCounts, modeTotal)
	sort.Slice(sm.WorkModes, func(i, j int) bool {
		if sm.WorkModes[i].Count != sm.WorkModes[j].Count {
			return sm.WorkModes[i].Count > sm.WorkModes[j].Count
		}
		return sm.WorkModes[i].Label < sm.WorkModes[j].Label
	})

	// 3. Location breakdown
	locCounts := make(map[string]int)
	locTotal := 0
	for _, app := range apps {
		loc := CanonicalizeLocation(app.Location)
		if loc == "" {
			continue
		}
		locCounts[loc]++
		locTotal++
	}
	sm.Locations = labelCountStats(locCounts, locTotal)
	sort.Slice(sm.Locations, func(i, j int) bool {
		if sm.Locations[i].Count != sm.Locations[j].Count {
			return sm.Locations[i].Count > sm.Locations[j].Count
		}
		return sm.Locations[i].Label < sm.Locations[j].Label
	})
	const maxLocations = 8
	if len(sm.Locations) > maxLocations {
		sm.Locations = sm.Locations[:maxLocations]
	}

	// 4. Pay statistics and histogram
	var payValues []float64
	payBuckets := map[string]int{
		"< $100K":       0,
		"$100K - $140K": 0,
		"$140K - $180K": 0,
		"$180K - $220K": 0,
		"$220K+":        0,
	}

	for _, app := range apps {
		if app.PayMax <= 0 {
			continue
		}
		payValues = append(payValues, app.PayMax)
		sm.Pay.Count++
		switch app.PaySource {
		case "POSTED":
			sm.Pay.PostedCount++
		case "est":
			sm.Pay.EstCount++
		}
		sm.Pay.AvgPayMax += app.PayMax
		if app.PayMax > sm.Pay.MaxPayMax {
			sm.Pay.MaxPayMax = app.PayMax
		}

		switch {
		case app.PayMax < 100000:
			payBuckets["< $100K"]++
		case app.PayMax <= 140000:
			payBuckets["$100K - $140K"]++
		case app.PayMax <= 180000:
			payBuckets["$140K - $180K"]++
		case app.PayMax <= 220000:
			payBuckets["$180K - $220K"]++
		default:
			payBuckets["$220K+"]++
		}
	}

	if sm.Pay.Count > 0 {
		sm.Pay.AvgPayMax /= float64(sm.Pay.Count)
		sort.Float64s(payValues)
		sm.Pay.MedianPayMax = median(payValues)

		orderedBands := []string{"< $100K", "$100K - $140K", "$140K - $180K", "$180K - $220K", "$220K+"}
		for _, band := range orderedBands {
			count := payBuckets[band]
			sm.PayHistogram = append(sm.PayHistogram, model.LabelCountStat{
				Label: band,
				Count: count,
				Pct:   safePct(count, sm.Pay.Count),
			})
		}
	}

	// 5. Score Quality Tiers for Pie Chart breakdown
	tierCounts := map[string]int{
		"Elite (≥4.5)":       0,
		"Strong (4.0-4.4)":   0,
		"Viable (3.5-3.9)":   0,
		"Moderate (3.0-3.4)": 0,
		"Below Bar (<3.0)":   0,
	}
	scoreTotal := 0
	for _, app := range apps {
		if app.Score <= 0 {
			continue
		}
		scoreTotal++
		switch {
		case app.Score >= 4.5:
			tierCounts["Elite (≥4.5)"]++
		case app.Score >= 4.0:
			tierCounts["Strong (4.0-4.4)"]++
		case app.Score >= 3.5:
			tierCounts["Viable (3.5-3.9)"]++
		case app.Score >= 3.0:
			tierCounts["Moderate (3.0-3.4)"]++
		default:
			tierCounts["Below Bar (<3.0)"]++
		}
	}
	if scoreTotal > 0 {
		qualityBarCount := 0
		for _, t := range ScoreTierLabels {
			count := tierCounts[t]
			if count > 0 {
				sm.ScoreTiers = append(sm.ScoreTiers, model.LabelCountStat{
					Label: t,
					Count: count,
					Pct:   safePct(count, scoreTotal),
				})
			}
			// Elite and Strong together = score >= 4.0
			if t == "Elite (≥4.5)" || t == "Strong (4.0-4.4)" {
				qualityBarCount += count
			}
		}
		sm.QualityBarPct = safePct(qualityBarCount, scoreTotal)
	}

	// 5.5 Seniority Mix Pie Chart
	seniorityCounts := map[string]int{
		"Executive":         0,
		"Staff / Principal": 0,
		"Lead / Manager":    0,
		"Senior":            0,
		"Mid-Level":         0,
		"Junior / Entry":    0,
	}
	seniorityTotal := 0
	for _, app := range apps {
		if app.Role == "" {
			continue
		}
		seniorityTotal++
		sen := deriveSeniority(app.Role)
		seniorityCounts[sen]++
	}
	if seniorityTotal > 0 {
		orderedSen := []string{"Executive", "Staff / Principal", "Lead / Manager", "Senior", "Mid-Level", "Junior / Entry"}
		for _, s := range orderedSen {
			count := seniorityCounts[s]
			if count > 0 {
				sm.SeniorityMix = append(sm.SeniorityMix, model.LabelCountStat{
					Label: s,
					Count: count,
					Pct:   safePct(count, seniorityTotal),
				})
			}
		}
	}

	// Insights are generated at render time (renderInsights) to respect the
	// active language toggle; do not store them here.

	return sm
}

// GenerateInsights produces localized strategic insights from metrics.
func GenerateInsights(sm model.StatsMetrics) []string {
	var insights []string

	// Volume & Fit insight
	if len(sm.Archetypes) > 0 {
		topArch := sm.Archetypes[0]
		var bestFitArch model.ArchetypeStat
		bestFitScore := 0.0
		for _, a := range sm.Archetypes {
			if a.Count >= 3 && a.AvgScore > bestFitScore && a.Label != "Unclassified" {
				bestFitScore = a.AvgScore
				bestFitArch = a
			}
		}
		if bestFitScore > 0 && bestFitArch.Label != topArch.Label {
			insights = append(insights, fmt.Sprintf(i18n.Current.InsightVolumeFit,
				topArch.Label, topArch.Count, topArch.Pct, bestFitArch.Label, bestFitScore))
		} else {
			insights = append(insights, fmt.Sprintf(i18n.Current.InsightVolumePrimary,
				topArch.Label, topArch.Count, topArch.Pct))
		}
	}

	// Work Mode insight
	if len(sm.WorkModes) > 0 {
		topMode := sm.WorkModes[0]
		insights = append(insights, fmt.Sprintf(i18n.Current.InsightWorkMode,
			topMode.Pct, i18n.Current.WorkModeLabel(topMode.Label)))
	}

	// Pay insight
	if sm.Pay.Count > 0 {
		insights = append(insights, fmt.Sprintf(i18n.Current.InsightPayBenchmark,
			sm.Pay.MedianPayMax/1000, sm.Pay.MaxPayMax/1000, sm.Pay.Count))
	}

	return insights
}

// labelCountStats converts a label->count map into sorted LabelCountStat
// rows with pct-of-total computed against denom.
func labelCountStats(counts map[string]int, denom int) []model.LabelCountStat {
	stats := make([]model.LabelCountStat, 0, len(counts))
	for label, count := range counts {
		stats = append(stats, model.LabelCountStat{
			Label: label,
			Count: count,
			Pct:   safePct(count, denom),
		})
	}
	return stats
}

// median returns the median of a pre-sorted slice of float64s.
func median(sorted []float64) float64 {
	n := len(sorted)
	if n == 0 {
		return 0
	}
	if n%2 == 1 {
		return sorted[n/2]
	}
	return (sorted[n/2-1] + sorted[n/2]) / 2
}

// deriveSeniority extracts the seniority level from a raw job title.
func deriveSeniority(role string) string {
	r := strings.ToLower(role)
	if containsWord(r, "chief") || containsWord(r, "vp") || containsWord(r, "svp") || containsWord(r, "evp") || strings.Contains(r, "vice president") || containsWord(r, "head") || containsWord(r, "director") {
		return "Executive"
	}
	if containsWord(r, "staff") || containsWord(r, "principal") || containsWord(r, "architect") || containsWord(r, "founding") {
		return "Staff / Principal"
	}
	if containsWord(r, "senior") || containsWord(r, "sr") {
		return "Senior"
	}
	if containsWord(r, "lead") || containsWord(r, "manager") {
		return "Lead / Manager"
	}
	if containsWord(r, "junior") || containsWord(r, "jr") || containsWord(r, "intern") || containsWord(r, "interns") || containsWord(r, "internship") || containsWord(r, "internships") || containsWord(r, "student") || containsWord(r, "students") || containsWord(r, "graduate") || containsWord(r, "graduates") {
		return "Junior / Entry"
	}
	return "Mid-Level"
}
