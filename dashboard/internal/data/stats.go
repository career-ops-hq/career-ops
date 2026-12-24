package data

import (
	"fmt"
	"regexp"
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

// locationAcronyms are region, country and city words that stay upper case,
// the same ones CanonicalizeLocation returns for a one-word value.
var locationAcronyms = map[string]bool{
	"usa": true, "us": true, "uk": true, "uae": true, "eu": true,
	"emea": true, "apac": true, "latam": true, "nyc": true, "ny": true,
	"sf": true, "dc": true,
}

// locationConnectors stay lower case inside a place name or a note
// ("Aix-en-Provence", "Remote (UK or EU)"), unless they begin the text.
var locationConnectors = map[string]bool{
	"en": true, "or": true, "and": true, "of": true, "the": true, "de": true, "la": true,
	"le": true, "del": true, "der": true, "von": true, "van": true,
	"du": true, "da": true, "di": true,
}

// titleCase returns a UTF-8 rune-aware title-cased version of s. Each run of
// letters is lowercased and its first rune upper-cased, so a word after "(",
// "-", "/" or "." starts a new run ("Remote (EMEA)", "Winston-Salem",
// "D.C."). A run in locationAcronyms is upper-cased whole, and a connector
// from locationConnectors stays lower case after the first run. An apostrophe stays
// inside its run, as before.
func titleCase(s string) string {
	words := strings.Fields(s)
	runs := 0
	for i, w := range words {
		var out []rune
		var run []rune
		flush := func() {
			if len(run) == 0 {
				return
			}
			lower := strings.ToLower(string(run))
			runs++
			if locationAcronym(lower) {
				out = append(out, []rune(strings.ToUpper(lower))...)
			} else if runs > 1 && locationConnectors[lower] {
				out = append(out, []rune(lower)...)
			} else {
				r := []rune(lower)
				r[0] = unicode.ToUpper(r[0])
				out = append(out, r...)
			}
			run = run[:0]
		}
		for _, r := range w {
			if unicode.IsLetter(r) || unicode.IsMark(r) || (r == '\'' && len(run) > 0) {
				run = append(run, r)
				continue
			}
			flush()
			out = append(out, r)
		}
		flush()
		words[i] = string(out)
	}
	return strings.Join(words, " ")
}

// canonicalRegionPart casings a comma-separated part after the city. A
// two-letter first word already written in capitals is a state or country code ("TX", "TX / Remote",
// "NY (Hybrid)"), so it stays upper case - a word that is no known code ("HO CHI MINH")
// title-cases with the rest.
func canonicalRegionPart(part string) string {
	part = strings.TrimSpace(part)
	if len([]rune(part)) <= 2 {
		return strings.ToUpper(part)
	}
	words := strings.Fields(part)
	// Case the whole part once, so a connector after a code ("US or Canada")
	// is not the first run of its own call and keeps its lower case.
	cased := strings.Fields(titleCase(part))
	for i, w := range words {
		if i == 0 && len(words) > 1 && w == strings.ToUpper(w) && len([]rune(w)) == 2 && unicode.IsLetter([]rune(w)[0]) && unicode.IsLetter([]rune(w)[1]) && (regionCodes[w] || locationAcronym(strings.ToLower(w))) {
			cased[0] = strings.ToUpper(w)
			continue
		}
		// A later letter run written as an uppercase state or province code
		// ("TX or CA", "TX/CA") keeps its capitals, wherever punctuation sits.
		// A lowercase run ("tx") keeps the title case, and so does a
		// connector that stands alone as a word ("TX OR CA"); joined by
		// punctuation the same letters are the code ("CA/OR" is Oregon).
		// Pair each raw run with the same-position run of the cased word. Casing
		// can change byte lengths ("İSTANBUL" -> "İstanbul"), so offsets of the
		// raw word never index the cased one; only the run sequence aligns.
		idxs := reLetterRun.FindAllStringIndex(cased[i], -1)
		rawRuns := reLetterRun.FindAllString(w, -1)
		if len(idxs) != len(rawRuns) {
			continue
		}
		var b strings.Builder
		last := 0
		for j, loc := range idxs {
			run := rawRuns[j]
			b.WriteString(cased[i][last:loc[0]])
			if len([]rune(run)) == 2 && run == strings.ToUpper(run) && regionCodes[run] && (!locationConnectors[strings.ToLower(run)] || len(rawRuns) > 1) {
				b.WriteString(run)
			} else {
				b.WriteString(cased[i][loc[0]:loc[1]])
			}
			last = loc[1]
		}
		b.WriteString(cased[i][last:])
		cased[i] = b.String()
	}
	return strings.Join(cased, " ")
}

// locationAcronym reports whether a lowercased word names a location acronym
// under Unicode case folding, so "ſf" resolves like "sf" in the same pass and
// repeated normalization is stable.
func locationAcronym(w string) bool {
	if locationAcronyms[w] {
		return true
	}
	for k := range locationAcronyms {
		if strings.EqualFold(w, k) {
			return true
		}
	}
	return false
}

var reLetterRun = regexp.MustCompile(`\pL+`)

// regionCodes are the US state and Canadian province codes. A two-letter word
// in capitals that is one of them stays upper case wherever it sits in a part.
var regionCodes = map[string]bool{
	"AL": true, "AK": true, "AZ": true, "AR": true, "CA": true, "CO": true,
	"CT": true, "DE": true, "DC": true, "FL": true, "GA": true, "HI": true,
	"ID": true, "IL": true, "IN": true, "IA": true, "KS": true, "KY": true,
	"LA": true, "ME": true, "MD": true, "MA": true, "MI": true, "MN": true,
	"MS": true, "MO": true, "MT": true, "NE": true, "NV": true, "NH": true,
	"NJ": true, "NM": true, "NY": true, "NC": true, "ND": true, "OH": true,
	"OK": true, "OR": true, "PA": true, "RI": true, "SC": true, "SD": true,
	"TN": true, "TX": true, "UT": true, "VT": true, "VA": true, "WA": true,
	"WV": true, "WI": true, "WY": true,
	"AB": true, "BC": true, "MB": true, "NB": true, "NL": true, "NS": true,
	"NT": true, "NU": true, "ON": true, "PE": true, "QC": true, "SK": true,
	"YT": true,
}

// regionCodeSegment reports a dash segment that names a region code rather
// than a city ("Boise - ID", "Remote - US"). isFalseCityState rejects a bare
// "id" as a request id, so a two-letter code is recognised before it (#8831).
func regionCodeSegment(segment string) bool {
	s := strings.TrimSpace(segment)
	runes := []rune(s)
	if len(runes) != 2 {
		return false
	}
	for _, r := range runes {
		if !unicode.IsLetter(r) {
			return false
		}
	}
	return regionCodes[strings.ToUpper(s)] || locationAcronym(strings.ToLower(s))
}

// emptyDashSegment reports a dash segment that names nothing: an empty one, a
// bare hyphen, or one that still opens with a hyphen because strings.Split took
// the space two separators share ("Boise - - ID" splits into "Boise" and
// "- ID"). Such a value names no place (#8831).
func emptyDashSegment(segment string) bool {
	s := strings.TrimSpace(segment)
	return s == "" || s == "—" || s == "-" || strings.HasPrefix(s, "- ")
}

// hasEmptyDashSegment reports an empty dash segment in the value as written,
// before the whitespace pass below would erase the evidence: "Remote - " keeps
// only a trailing hyphen once trimmed, and "Boise -  - ID" loses the empty
// segment between the separators (#8831).
func hasEmptyDashSegment(raw string) bool {
	if !strings.Contains(raw, " - ") {
		return strings.HasSuffix(strings.TrimSpace(raw), " -") || strings.HasSuffix(strings.TrimSpace(raw), " - ")
	}
	for _, segment := range strings.Split(raw, " - ") {
		if emptyDashSegment(segment) {
			return true
		}
	}
	return false
}

// locationNoisePart reports a comma-separated part that names no place, the
// same strings the whole-label filter rejects, including one that only a dash
// segment of the part names ("TX - N/A"). A noise component rejects the whole
// location: "Berlin, TX - N/A" is not a location with a state (#8831).
func locationNoisePart(part string) bool {
	for _, segment := range strings.Split(part, " - ") {
		if emptyDashSegment(segment) {
			return true
		}
		s := strings.TrimSpace(segment)
		if strings.EqualFold(s, "n/a") {
			return true
		}
	}
	return false
}

// CanonicalizeLocation normalizes casing and eliminates noise strings from location data.
func CanonicalizeLocation(raw string) string {
	// One pass of whitespace normalization, so a non-breaking space around a
	// dash or between words is the ASCII space the rules below look for. A
	// value that skipped this stored "Remote, Tx - Usa" while the statistics
	// label, canonicalized again, showed "Remote, TX - USA" (#8831).
	loc := strings.Join(strings.Fields(raw), " ")
	// A dash segment with nothing in it rejects the whole value. Checked as
	// written, because the pass above erases the evidence, and again after it,
	// because a non-breaking space only becomes a separator here (#8831).
	if hasEmptyDashSegment(raw) || hasEmptyDashSegment(loc) {
		return ""
	}
	if loc == "" || loc == "—" || loc == "-" || strings.EqualFold(loc, "n/a") {
		return ""
	}

	parts := strings.Split(loc, ",")
	if len(parts) == 1 {
		// "Remote - USA" is one comma-free component but two words of casing.
		if strings.Contains(loc, " - ") {
			segments := strings.Split(loc, " - ")
			for i, segment := range segments {
				if emptyDashSegment(segment) {
					return ""
				}
				// A dash segment can name a region code rather than a city
				// ("Boise - ID"). The city-only filter below rejects a bare
				// "id" as a request id, so a code is recognised first (#8831).
				if regionCodeSegment(segment) {
					segments[i] = canonicalRegionPart(segment)
					continue
				}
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
		case "usa":
			return "USA"
		case "uk":
			return "UK"
		case "uae":
			return "UAE"
		case "eu":
			return "EU"
		case "nyc":
			return "NYC"
		case "sf":
			return "SF"
		case "la":
			return "LA"
		case "emea":
			return "EMEA"
		case "apac":
			return "APAC"
		case "latam":
			return "LATAM"
		default:
			// Keep original casing for region codes ("Texas or CA"); a plain
			// two-letter word ("na") keeps ordinary title case.
			if len([]rune(c)) > 2 || regionCodes[strings.ToUpper(c)] || locationAcronym(c) {
				return canonicalRegionPart(strings.TrimSpace(parts[0]))
			}
			return titleCase(c)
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
		if locationNoisePart(state) {
			return ""
		}
		return city + ", " + canonicalRegionPart(state)
	}

	// 3+ parts: normalize every component using the stable casing rule and filter false positives.
	var normalized []string
	cityDone := false
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed == "" {
			continue
		}
		if !cityDone {
			// The first NONEMPTY component is the city, wherever it sat in the
			// raw string; an empty leading component must not shift a region
			// into the city slot (idempotence).
			city := CanonicalizeLocation(trimmed)
			if city == "" {
				return ""
			}
			normalized = append(normalized, city)
			cityDone = true
		} else {
			if locationNoisePart(trimmed) {
				return ""
			}
			normalized = append(normalized, canonicalRegionPart(trimmed))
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

// isDollarPay reports whether a pay range is in dollars. PayMax is the top of
// the range as written, so a yen, euro or "A$" figure is not a dollar amount
// and must not be averaged or bucketed with them. A range with no currency
// symbol ("150-200K") is kept, as before.
func isDollarPay(payRange string) bool {
	for _, tok := range currencyTokens {
		if tok == "$" || tok == "USD" {
			continue
		}
		if strings.Contains(payRange, tok) {
			return false
		}
	}
	for i := 0; i < len(payRange); i++ {
		if payRange[i] != '$' || i == 0 {
			continue
		}
		// The letter run right before the "$" (skipping spaces) names the
		// currency. "US$", "USD$" and "US $" are dollars; a foreign-dollar
		// prefix, glued or spaced ("A$", "HK$", "AU $"), is not. A longer
		// word that merely ends in one ("AUS$", "Salary $") is neither.
		j := i - 1
		for j >= 0 && payRange[j] == ' ' {
			j--
		}
		k := j
		for k >= 0 && ((payRange[k] >= 'A' && payRange[k] <= 'Z') || (payRange[k] >= 'a' && payRange[k] <= 'z')) {
			k--
		}
		run := payRange[k+1 : j+1]
		if run == "" || len(run) > 3 {
			continue
		}
		up := strings.ToUpper(run)
		if up == "US" || up == "USD" {
			continue
		}
		if foreignDollarPrefixes[up] {
			return false
		}
	}
	return true
}

// foreignDollarPrefixes are the country letters that turn "$" into another
// dollar currency, from the same set derive.go reads after a range.
var foreignDollarPrefixes = map[string]bool{
	"A": true, "AU": true, "AUS": true, "AUD": true,
	"C": true, "CA": true, "CAN": true, "CAD": true, "NZ": true, "NZD": true, "S": true,
	"SG": true, "SGD": true, "HK": true, "HKD": true, "MX": true, "MXN": true, "R": true, "NT": true,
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
		if app.PayMax <= 0 || !isDollarPay(app.PayRange) {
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
	if containsWord(r, "chief") || containsWord(r, "vp") || containsWord(r, "svp") || containsWord(r, "evp") || strings.Contains(r, "vice president") || containsWord(r, "head") || containsWord(r, "director") ||
		containsWord(r, "president") || containsWord(r, "cto") || containsWord(r, "ceo") || containsWord(r, "cfo") || containsWord(r, "coo") || containsWord(r, "cio") || containsWord(r, "ciso") || containsWord(r, "cpo") || containsWord(r, "cmo") {
		return "Executive"
	}
	if containsWord(r, "staff") || containsWord(r, "principal") || containsWord(r, "distinguished") || containsWord(r, "architect") || containsWord(r, "founding") {
		return "Staff / Principal"
	}
	if containsWord(r, "senior") || containsWord(r, "sr") {
		return "Senior"
	}
	if containsWord(r, "junior") || containsWord(r, "jr") || containsWord(r, "intern") || containsWord(r, "interns") || containsWord(r, "internship") || containsWord(r, "internships") || containsWord(r, "student") || containsWord(r, "students") || containsWord(r, "graduate") || containsWord(r, "graduates") ||
		containsWord(strings.ReplaceAll(r, "-", " "), "entry level") || containsWord(r, "trainee") || containsWord(r, "apprentice") || containsWord(r, "new grad") || containsWord(r, "fresher") || containsWord(r, "freshers") {
		return "Junior / Entry"
	}
	if containsWord(r, "lead") || containsWord(r, "manager") {
		return "Lead / Manager"
	}
	return "Mid-Level"
}
