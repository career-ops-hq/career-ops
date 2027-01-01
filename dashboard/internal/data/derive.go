package data

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// The tracker's Notes column is free-text, but evaluations write it with stable
// conventions: work mode ("Remote US", "Charlotte NC (Hybrid)"), a pay range
// ("$140-210K (POSTED)" / "~$150-220K (est)") and event dates ("Rejected
// 2026-06-04"). These regexes lift that structure back out so the dashboard can
// show Location / Pay / Last-contact columns without a tracker schema change.
var (
	// Pay amounts in user-written Notes. Currencies are listed in currencyTokens
	// below — the regex is assembled from that slice in three positions
	// (prefix, optional range-prefix, suffix) so adding a new currency is a
	// one-line append. The B suffix is matched too (not for pay itself, but so
	// a billion-scale valuation like "$7.6B" is captured as one token and can
	// be excluded by reFundingContext below — otherwise the "B" would be left
	// dangling after the match and the trailing "valuation" check would never
	// see it). payCeiling is currency-naive; PayMax sorts numerically.
	reMoneySpan = buildMoneySpanRegex(currencyTokens)
	// ISO dates embedded in notes ("Rejected 2026-06-04", "viewed 2026-06-04")
	reISODate = regexp.MustCompile(`\b20\d{2}-\d{2}-\d{2}\b`)

	// "posted 2026-08-07" / "Posted: 2026-08-07" — when the requisition went
	// live, as written into the tracker notes. Distinct from the "(POSTED)"
	// pay-source marker, which carries no date.
	//
	// Anchored to the start of a line or a note segment, NOT to a word boundary.
	// The date this matches is subtracted from the last-contact scan below, so
	// an over-broad match does not merely mislabel a date — it deletes a real
	// interaction. With `\bposted`, the note "Recruiter posted 2026-07-20 update
	// on the req" on a row dated 2026-06-01 moved LastContact from 2026-07-20
	// back to 2026-06-01: a recruiter contact that happened, silently gone.
	// Segment-anchored, that same prose is left alone and only a deliberate
	// `posted: <date>` segment is read as posting metadata.
	//
	// Capture 1 is the anchor itself so the stripping below can put it back;
	// capture 2 is the date. The colon form accepts no space after it
	// ("posted:2026-07-15"), the bare form requires one, so "posted2026-07-15"
	// is not a date segment.
	rePostedOn = regexp.MustCompile(`(?im)(^|[;|])[^\S\n]*posted(?::[^\S\n]*|[^\S\n]+)(20\d{2}-\d{2}-\d{2})\b`)
	// "City ST" / "City, ST" with a strict two-letter US state code so prose like
	// "Sams AI" or "Kerin Colby DONE" can't false-positive.
	reCityState = regexp.MustCompile(`\b([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){0,2}),? (A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b`)
	// Explicit "Location: <value>" in notes; the value ends at ";" or a newline.
	reLocationLabel = regexp.MustCompile(`(?i)\blocation:\s*([^;\n]+)`)
	// The labels boards print for a remote job without the word "remote":
	// Workday's "Work from Home, United States", "WFH", "Telecommute".
	// Matched on the lowercased role, notes and location.
	reRemoteSynonym = regexp.MustCompile(`\b(?:work[-\s]+from[-\s]+home|wfh|telecommut(?:e|ing))\b`)
	// International cities, checked only when no US "City, ST" matches, so
	// European/other non-US roles still surface a Location. Cities only (not bare
	// country names) to avoid prose false-positives like "Portugal eligible" or
	// "remote in Germany", which describe eligibility, not the job's location.
	reCityIntl = regexp.MustCompile(`(?i)\b(Porto|Lisbon|London|Berlin|Munich|Hamburg|Frankfurt|Cologne|D(?:ü|u)sseldorf|Stuttgart|Z(?:ü|u)rich|Geneva|Lausanne|Basel|Dublin|Cork|Amsterdam|Rotterdam|Eindhoven|Utrecht|Paris|Lyon|Madrid|Barcelona|Valencia|Stockholm|Gothenburg|Malm(?:ö|o)|Copenhagen|Oslo|Helsinki|Milan|Rome|Turin|Vienna|Brussels|Ghent|Antwerp|Luxembourg|Warsaw|Krak(?:ó|o)w|Wroc(?:ł|l)aw|Tallinn|Riga|Vilnius|Prague|Brno|Budapest|Bucharest|Sofia|Athens|Bengaluru|Bangalore|Singapore|Sydney|Toronto|Vancouver|Tel Aviv|S(?:ã|a)o Paulo)\b`)
	// Individual amounts inside an already-matched span: "140", "210K", "209,983".
	// A K, M or B is a multiplier only when no letter follows it, so the "B" of
	// "180,000 BRL", the "M" of "MXN" and the "K" of "KRW" are not read as
	// billions, millions or thousands.
	reMoneyPart = regexp.MustCompile(`(\d[\d,]*(?:\.\d+)?)\s*([KkMmBb]\b)?`)
	// One figure whose dot groups thousands, as German, Spanish or Brazilian
	// postings write it: "90.000".
	reDotThousands = regexp.MustCompile(`^[1-9]\d{0,2}\.\d{3}$`)
	// Estimate markers: "(est)", "(est;", "market est)" or "market" as its own
	// word — but not "(EST/CST" timezones, "interest)" or "marketing".
	reEstHint = regexp.MustCompile(`\(est[),;. ]|\best\)|\bmarket\b`)
	// Funding/valuation context immediately after a money match: "$600M
	// valuation", "$124M total raised", "$70M Series C" describe the company,
	// not pay, and must not be picked up as the Pay column's figure.
	// A rate period right after a money match: "$120/hr", "$4,000/month",
	// "$50 per hour".
	reRatePeriod     = regexp.MustCompile(`(?i)^\s*(?:/|per\s+|a\s+)\s*(?:hr|hour|day|wk|week|mo|month)\b`)
	reMoneyRangeSep  = regexp.MustCompile(`[-–—]|\s+to\s+`)
	reFundingContext = regexp.MustCompile(`(?i)^\s*(valuation|(total\s+)?raised|series\s|round\b)`)
)

// currencyTokens is the single source of truth for currencies the dashboard
// recognizes in Notes. Suffix tokens emit without trailing space — the
// leading \s+ prevents the trailing-space-eat bug ("150-200K PLN ").
var currencyTokens = []string{
	"$", "€", "£", "¥", "₹", "₺", "₩", "zł", "₴",
	"CHF", "EUR", "USD", "GBP", "PLN", "UAH",
	"JPY", "CNY", "INR", "BRL", "SEK", "NOK", "DKK", "TRY", "KRW",
	"AUD", "CAD", "MXN", "SGD", "HKD", "ZAR",
}

// buildMoneySpanRegex assembles the regex from an explicit currency list,
// emitting each token in three positions (prefix, optional range-prefix,
// suffix). Adding a new currency is a one-line append to currencyTokens;
// An empty list produces a regex that matches nothing.
func buildMoneySpanRegex(currencies []string) *regexp.Regexp {
	if len(currencies) == 0 {
		return regexp.MustCompile(`\b\B`)
	}
	prefixParts, rangePrefixParts, suffixParts := make([]string, 0, len(currencies)), make([]string, 0, len(currencies)), make([]string, 0, len(currencies))
	for _, tok := range currencies {
		// QuoteMeta: "$" is end-of-string anchor, "." is wildcard, etc.
		q := regexp.QuoteMeta(tok)
		if isBareSymbol(tok) {
			prefixParts = append(prefixParts, q)
			rangePrefixParts = append(rangePrefixParts, q)
			suffixParts = append(suffixParts, q)
		} else {
			prefixParts = append(prefixParts, q+" ?")
			rangePrefixParts = append(rangePrefixParts, q+" ?")
			suffixParts = append(suffixParts, q)
		}
	}
	// A composite dollar prefix ("US$", "USD$") is accepted on the second
	// endpoint of a range ("$140K to US$210K"). The first endpoint needs no
	// entry: withDollarPrefix already reads "US$140K" as the bare "$" span.
	rangePrefixParts = append(rangePrefixParts, `US\$ ?`, `USD\$ ?`)
	// Left boundary guard (RE2 has no lookbehind) on the amount-first branch
	// only: stops "G18 EUR" / "IC4 EUR" level codes from being read as tiny
	// money spans that shadow the real amount later in the string (#4600).
	// A currency-first span is anchored by its token, so it still matches
	// right after a letter ("US$120K", "年収¥8M"). Real span: group 1
	// (currency first) or group 2 (amount first).
	// A range reads "140-210K", with an en dash or an em dash, "140K to
	// 210K USD", or "$140K to $210K". The "to" form needs a currency on the second amount, so prose like
	// "$20 to 25 people" is not read as a range.
	pattern := fmt.Sprintf(
		`(~?(?:%[1]s)\s*\d[\d,]*(?:\.\d+)?[KkMmBb]?`+
			`(?:\s*[-–—]\s*(?:%[2]s)?\d[\d,]*(?:\.\d+)?[KkMmBb]?`+
			`|\s+to\s+(?:%[2]s)\d[\d,]*(?:\.\d+)?[KkMmBb]?)?)`+
			`|(?:^|[^\p{L}\p{N}])(~?\d[\d,]*(?:\.\d+)?[KkMmBb]?`+
			`(?:\s*[-–—]\s*\d[\d,]*(?:\.\d+)?[KkMmBb]?`+
			`|\s+to\s+\d[\d,]*(?:\.\d+)?[KkMmBb]?)?`+
			`\s+(?:%[3]s))`,
		strings.Join(prefixParts, "|"),
		strings.Join(rangePrefixParts, "|"),
		strings.Join(suffixParts, "|"),
	)
	return regexp.MustCompile(pattern)
}

// isBareSymbol reports whether a currency token is a symbol ("$", "€", "£",
// "zł", "₴") rather than an ISO code ("PLN", "UAH", "CHF"). Rule: no
// uppercase ASCII letter ⇒ bare.
func isBareSymbol(tok string) bool {
	for _, r := range tok {
		if r >= 'A' && r <= 'Z' {
			return false
		}
	}
	return true
}

// reDollarPrefix is a currency prefix written right before a dollar sign:
// "A$", "C$", "NZ$", "HK$", "S$", lowercase or spaced ("aud$140K", "AU $140K").
// Only the few bytes before the "$" are searched: one boundary rune plus up to
// three letters and one optional space.
var reDollarPrefix = regexp.MustCompile(`(?:^|[^\p{L}\p{N}])([A-Za-z]{1,3})( ?)$`)

// withDollarPrefix moves a span that starts at "$" back over a currency prefix
// glued to it, so "A$150K-200K" keeps its Australian identity instead of
// reading as "$150K-200K". "US$" and "USD$" are dollars and stay as the bare
// "$" span. A spaced word is kept only when it names a known foreign prefix
// ("AU $140K" keeps the "AU", and so does the uppercase "C" in "C $120K");
// the lowercase article "a" and ordinary words before the "$" are left out.
func withDollarPrefix(notes string, start int) int {
	if start <= 0 || notes[start] != '$' {
		return start
	}
	window := notes[:start]
	if len(window) > 8 {
		window = window[len(window)-8:]
	}
	m := reDollarPrefix.FindStringSubmatchIndex(window)
	if m == nil {
		return start
	}
	prefix := strings.ToUpper(window[m[2]:m[3]])
	if prefix == "US" || prefix == "USD" {
		return start
	}
	// A spaced prefix names a currency only when it is recognized, and a
	// single-letter one only in uppercase: a lone lowercase letter is the
	// article ("Offers a $140K-200K base salary"), while "C $120K" is
	// Canadian and stays.
	if m[4] != m[5] {
		if !foreignDollarPrefixes[prefix] {
			return start
		}
		if raw := window[m[2]:m[3]]; len(raw) == 1 && raw != strings.ToUpper(raw) {
			return start
		}
	}
	return start - (len(window) - m[2])
}

// hasLeadingZeroAmount reports whether a money span holds an integer written
// with a leading zero ("000", "05"), which is a fragment of a grouped number.
func hasLeadingZeroAmount(span string) bool {
	for _, p := range reMoneyPart.FindAllStringSubmatch(span, -1) {
		n := p[1]
		if len(n) > 1 && n[0] == '0' && !strings.HasPrefix(n, "0.") && !strings.HasPrefix(n, "0,") {
			return true
		}
	}
	return false
}

// isDotFragment reports whether notes[start:end] is cut out of a longer dotted
// number: "250.000 EUR" in "1.250.000 EUR", or "€1.250" in "€1.250.000".
func isDotFragment(notes string, start, end int) bool {
	digit := func(i int) bool { return i >= 0 && i < len(notes) && notes[i] >= '0' && notes[i] <= '9' }
	return digit(start) && start > 0 && notes[start-1] == '.' && digit(start-2) ||
		digit(end-1) && end < len(notes) && notes[end] == '.' && digit(end+1)
}

func asciiDigit(b byte) bool {
	return b >= '0' && b <= '9'
}

func asciiLetter(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

// isGroupingFragment reports whether notes[start:end] is one piece of a longer
// number written with a space or apostrophe as the thousands separator. The
// scan keeps only the last group of "150 500 SEK" ("500 SEK") and stops at the
// first of "CHF 150 500" ("CHF 150"); a grouped amount is one figure, never a
// piece of it. A following group of three digits only counts when neither a
// digit nor a letter follows it, so "$100 401k match" keeps its $100.
func isGroupingFragment(notes string, start, end int) bool {
	isSep := func(b byte) bool { return b == ' ' || b == '\'' }
	if start >= 2 && isSep(notes[start-1]) && asciiDigit(notes[start-2]) {
		run := start - 2
		for run >= 0 && asciiDigit(notes[run]) {
			run--
		}
		if start-2-run <= 3 && (run < 0 || !asciiLetter(notes[run])) {
			return true
		}
	}
	if end+3 < len(notes) && isSep(notes[end]) && asciiDigit(notes[end+1]) && asciiDigit(notes[end+2]) && asciiDigit(notes[end+3]) {
		if end+4 >= len(notes) || (!asciiDigit(notes[end+4]) && !asciiLetter(notes[end+4])) {
			return true
		}
	}
	return false
}

// payCeiling converts a matched pay span to its top dollar amount for sorting:
// "$140-210K" → 210000, "$174,986-209,983" → 209983, "$170K" → 170000.
func payCeiling(span string) float64 {
	top := 0.0
	for _, p := range reMoneyPart.FindAllStringSubmatch(span, -1) {
		amount := strings.ReplaceAll(p[1], ",", "")
		// "82.500K" and "1.250M" keep the decimal point.
		if p[2] == "" && reDotThousands.MatchString(p[1]) {
			amount = strings.Replace(amount, ".", "", 1)
		}
		v, err := strconv.ParseFloat(amount, 64)
		if err != nil {
			continue
		}
		switch strings.ToLower(p[2]) {
		case "k":
			v *= 1_000
		case "m":
			v *= 1_000_000
		case "b":
			v *= 1_000_000_000
		}
		if v > top {
			top = v
		}
	}
	return top
}

// validISODate reports whether d is a real calendar date. The note regexes
// only match the shape, so "2026-13-45" or a ticket id reads as a date.
func validISODate(d string) bool {
	_, err := time.Parse("2006-01-02", d)
	return err == nil
}

// deriveNoteFields populates Location, WorkMode, PayRange, PaySource and
// LastContact from the application's Notes (plus Role for work-mode keywords).
func deriveNoteFields(app *model.CareerApplication) {
	lower := strings.ToLower(app.Role + " " + app.Notes + " " + app.Location)

	// Location: an explicit value (tracker Location column, already set by the
	// reader, then a "Location: ..." segment in the notes ending at ";" or a
	// newline) is kept whatever the town. Otherwise infer the first "City, ST" in
	// the notes, falling back to the role title (some tracker rows carry the city
	// there, e.g. "... — Charlotte, NC"). When no US "City, ST" is present, fall
	// back to an international city/country so European and other non-US roles
	// still show a Location.
	if app.Location == "" {
		if m := reLocationLabel.FindStringSubmatch(app.Notes); m != nil {
			app.Location = CanonicalizeLocation(m[1])
		}
	}
	if app.Location == "" {
		if m := reCityState.FindStringSubmatch(app.Notes); m != nil {
			app.Location = CanonicalizeLocation(m[1] + ", " + m[2])
		}
	}
	if app.Location == "" {
		if m := reCityState.FindStringSubmatch(app.Role); m != nil {
			app.Location = CanonicalizeLocation(m[1] + ", " + m[2])
		}
	}
	if app.Location == "" {
		if m := reCityIntl.FindString(app.Notes); m != "" {
			app.Location = CanonicalizeLocation(m)
		}
	}
	if app.Location == "" {
		if m := reCityIntl.FindString(app.Role); m != "" {
			app.Location = CanonicalizeLocation(m)
		}
	}

	// Work mode: hybrid beats remote ("Remote/hybrid" means office days exist);
	// "remote-first" / "remote + flex" is softer than fully remote;
	// a bare city+state with no keyword implies fully on-site.
	switch {
	case strings.Contains(lower, "hybrid"):
		app.WorkMode = "Hybrid"
	case strings.Contains(lower, "remote") &&
		(strings.Contains(lower, "flex") ||
			strings.Contains(lower, "remote-first") ||
			strings.Contains(lower, "remote first")):
		app.WorkMode = "RemoteFlex"
	case strings.Contains(lower, "remote") || reRemoteSynonym.MatchString(lower):
		app.WorkMode = "Remote"
	case strings.Contains(lower, "onsite") || strings.Contains(lower, "on-site") || strings.Contains(lower, "in-office"):
		app.WorkMode = "Full"
	case app.Location != "":
		app.WorkMode = "Full"
	}

	// Pay: prefer the first $-range; fall back to the first lone $-amount
	// (e.g. "$170K min floor") only when no range exists. Skip money spans
	// that are actually funding/valuation figures ("$600M valuation", "$70M
	// Series C") — they describe the company, not compensation.
	// Submatch group 1 or 2: the real span, without reMoneySpan's boundary guard.
	type paySpan struct {
		text string
		rate bool
	}
	var matches []paySpan
	for _, m := range reMoneySpan.FindAllStringSubmatchIndex(app.Notes, -1) {
		start, end := m[2], m[3]
		if start < 0 {
			start, end = m[4], m[5]
		}
		if reFundingContext.MatchString(app.Notes[end:]) {
			continue
		}
		// "150 000 USD" (a space as thousands separator) leaves "000 USD"
		// once the amount-first branch starts after the space. A number with
		// a leading zero is a fragment, not an amount.
		if hasLeadingZeroAmount(app.Notes[start:end]) || isDotFragment(app.Notes, start, end) || isGroupingFragment(app.Notes, start, end) {
			continue
		}
		start = withDollarPrefix(app.Notes, start)
		matches = append(matches, paySpan{
			text: app.Notes[start:end],
			rate: reRatePeriod.MatchString(app.Notes[end:]),
		})
	}
	var chosen *paySpan
	for i := range matches {
		if reMoneyRangeSep.MatchString(matches[i].text) {
			chosen = &matches[i]
			break
		}
	}
	if chosen == nil && len(matches) > 0 {
		chosen = &matches[0]
	}
	if chosen != nil {
		app.PayRange = chosen.text
	}
	// An hourly, daily, weekly or monthly rate is not an annual figure, so it
	// keeps its text but must not sort as a tiny yearly salary.
	if chosen == nil || !chosen.rate {
		app.PayMax = payCeiling(app.PayRange)
	}
	if app.PayRange != "" {
		switch {
		case strings.Contains(lower, "(posted"):
			app.PaySource = "POSTED"
		case reEstHint.MatchString(lower):
			app.PaySource = "est"
		}
	}

	// Posting date: when the requisition went live. Drives the POSTED column,
	// which answers "is this req still plausibly being worked?" — a role posted
	// yesterday is a very different bet from one that has sat open for months.
	// Two posting segments in one note is a re-post, not a contradiction: the
	// column answers "how long has this been open", so the latest one is the
	// live requisition and the earlier one is history. Taking the first match
	// would pin the row to a req that has already been replaced.
	for _, m := range rePostedOn.FindAllStringSubmatch(app.Notes, -1) {
		if validISODate(m[2]) && m[2] > app.PostedOn {
			app.PostedOn = m[2]
		}
	}

	// Last contact: the most recent ISO date mentioned anywhere in the notes
	// (rejections, recruiter views, phone screens), else the applied date.
	// The posting date is stripped first — when the req went live is not an
	// interaction with the company, and letting it through would show a
	// freshly-posted role as if it had just been touched.
	// "$1" keeps the anchor (the line start or the `;`/`|` separator) so removing
	// a segment cannot weld its neighbours into one.
	contactNotes := rePostedOn.ReplaceAllString(app.Notes, "$1")
	last := app.Date
	for _, d := range reISODate.FindAllString(contactNotes, -1) {
		if validISODate(d) && d > last {
			last = d
		}
	}
	app.LastContact = last
}
