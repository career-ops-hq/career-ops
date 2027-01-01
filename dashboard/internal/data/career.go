package data

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/santifer/career-ops/dashboard/internal/model"
	"golang.org/x/text/unicode/norm"
)

var (
	// A Score cell's number before "/5", spaced or not. Without one, a number from 0
	// to 5 that the cell starts with ("4.2", "4.2 out of 5") is the score. One
	// before a slash and another number ("8 / 50", "4 / 10") is not.
	reScoreValue     = regexp.MustCompile(`(\d+[.,]?\d*)[\s\p{Z}]*[/／][\s\p{Z}]*5(?:\D|$)`)
	reScoreAlone     = regexp.MustCompile(`^([0-4](?:[.,]\d*)?|5(?:[.,]0*)?)(?:[\s\p{Z}]+[^\s\p{Z}/／]|$)`)
	reSeparatorRow   = regexp.MustCompile(`^\|\s*:?-+:?(?:\s*\|\s*:?-+:?)*\s*\|?\s*$`)
	reArchetype      = regexp.MustCompile(`(?i)\*\*(?:Arquetipo|Archetype)(?:\s+(?:detectado|detected))?\*\*\s*\|\s*(.+)`)
	reTlDr           = regexp.MustCompile(`(?i)\*\*TL;DR\*\*\s*\|\s*(.+)`)
	reTlDrColon      = regexp.MustCompile(`(?i)\*\*TL;DR:\*\*\s*(.+)`)
	reRemote         = regexp.MustCompile(`(?i)\*\*Remote\*\*\s*\|\s*(.+)`)
	reComp           = regexp.MustCompile(`(?i)\*\*Comp\*\*\s*\|\s*(.+)`)
	reArchetypeColon = regexp.MustCompile(`(?i)\*\*(?:Arquetipo|Archetype):\*\*\s*(.+)`)
	reArchetypeYAML  = regexp.MustCompile(`(?m)^archetype:\s*"?([^"\n]+)"?\s*$`)
	reReportURL      = regexp.MustCompile(`(?m)^\*\*URL:\*\*\s*(https?://\S+)`)
	reReportLabel    = regexp.MustCompile(`^\d+$`)
	// Backslash escapes a markdown link destination may carry; mirrors the
	// unescape in tracker-parse.mjs markdownLinkDestination().
	reMarkdownDestEscape = regexp.MustCompile(`\\([\\()<> ])`)
	reBatchID            = regexp.MustCompile(`(?m)^\*\*Batch ID:\*\*\s*(\d+)`)
	reDiscardKey         = regexp.MustCompile(`^discard_reasons:\s*$`)
	reDiscardItem        = regexp.MustCompile(`^\s*-\s+(\S.*)$`)
	reRemoteColon        = regexp.MustCompile(`(?i)\*\*Remote:\*\*[ \t]*([^\n]+)`)
	reCompColon          = regexp.MustCompile(`(?i)\*\*Comp:\*\*[ \t]*([^\n]+)`)
	// A status cell whose date is joined by a hyphen, `Contestada-2026-01-02`.
	reJoinedStatusDate = regexp.MustCompile(`-\d{4}-\d{2}-\d{2}$`)
	// The date decoration stripStatusDecoration() in tracker-utils.mjs removes:
	// one written ahead of the state (`2026-01-02 Applied`) and one after it,
	// with or without a separator (`Offer (2026-01-02)`, `Hired, 2026-01-02`,
	// `Offer on 2026-01-02`). Keep both in step with STATUS_DATE_RE and
	// LEADING_STATUS_DATE_RE there.
	reLeadingStatusDate  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}\b[\s,:–—-]*`)
	reTrailingStatusDate = regexp.MustCompile(`(?i)\s*(?:[-–—,:/(]\s*)?(?:\bon\s+)?\d{4}-\d{2}-\d{2}\)?.*$`)
)

// resolveReportPath converts a report link from the tracker into a path
// relative to careerOpsPath. Links are normally relative to the tracker
// file's own directory (see merge-tracker.mjs link normalization, #760);
// legacy trackers may still carry root-relative links, so fall back to the
// raw link when the tracker-relative resolution does not exist on disk.
func resolveReportPath(careerOpsPath, trackerPath, link string) string {
	resolved := filepath.Join(filepath.Dir(trackerPath), link)
	if _, err := os.Stat(resolved); err != nil {
		legacy := filepath.Join(careerOpsPath, link)
		if _, err2 := os.Stat(legacy); err2 == nil {
			resolved = legacy
		}
	}
	rel, err := filepath.Rel(careerOpsPath, resolved)
	if err != nil {
		// Cross-volume (Windows) has no relative form. Keep the legacy raw
		// link only when it is itself a contained relative path.
		if IsSafeRepoRelativePath(link) {
			return link
		}
		return ""
	}
	// A `Report` cell is tracker data, not a trusted path. Every consumer
	// joins the result against careerOpsPath and reads it, so a link that
	// walks out of the data root must not resolve — the same rule the PDF
	// path already applies to crafted tracker rows.
	if !IsSafeRepoRelativePath(rel) {
		return ""
	}
	return rel
}

// repoRootMarker identifies a career-ops checkout. path-resolver.mjs is chosen
// because that file IS the Node implementation of this same resolution, so the
// two cannot disagree about which directory is the root.
const repoRootMarker = "path-resolver.mjs"

// ancestorWithMarker returns the first directory at or above `start` that holds
// the marker, or "" when there is none.
//
// Only fs.ErrNotExist is treated as "not here". Any other stat error means the
// directory exists and could not be examined, and walking past it would anchor
// the data root somewhere else entirely — so it is surfaced rather than
// swallowed into a silent fallback.
func ancestorWithMarker(start string) (string, error) {
	dir := start
	for {
		_, err := os.Stat(filepath.Join(dir, repoRootMarker))
		if err == nil {
			return dir, nil
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return "", fmt.Errorf("look for %s in %s: %w", repoRootMarker, dir, err)
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", nil
		}
		dir = parent
	}
}

// FindRepoRoot locates the career-ops checkout independent of the working
// directory, or "" when it cannot be found.
//
// AGENTS.md and DATA_CONTRACT.md both say a relative CAREER_OPS_ROOT /
// CAREER_OPS_TRACKER is "resolved relative to the repository root", and
// path-resolver.mjs does that with no reference to cwd at all — it resolves
// against its own __dirname.
//
// Two sources, in order of reliability:
//
//	cwd and its ancestors     being run from anywhere inside the checkout
//	the executable and its    a binary built in the checkout but run from
//	ancestors                 outside it, which cwd cannot answer
//
// Exported so main.go uses this one rather than keeping a second search of its
// own: CAREER_OPS_TRACKER resolves through here, and two walkers that disagree
// would let the dashboard and its tracker land on different roots.
func FindRepoRoot() (string, error) {
	if cwd, err := os.Getwd(); err == nil {
		root, statErr := ancestorWithMarker(cwd)
		if statErr != nil {
			return "", statErr
		}
		if root != "" {
			return root, nil
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return "", nil
	}
	if resolved, linkErr := filepath.EvalSymlinks(exe); linkErr == nil {
		exe = resolved
	}
	root, statErr := ancestorWithMarker(filepath.Dir(exe))
	if statErr != nil {
		return "", statErr
	}
	return root, nil
}

// getRepoRoot keeps the previous contract for callers that have nowhere to put
// an error: the checkout when it can be found, cwd otherwise.
func getRepoRoot() string {
	if root, err := FindRepoRoot(); err == nil && root != "" {
		return root
	}
	cwd, err := os.Getwd()
	if err != nil {
		return "."
	}
	return cwd
}

func resolveTrackerPath(careerOpsPath string) string {
	if envTracker := strings.TrimSpace(os.Getenv("CAREER_OPS_TRACKER")); envTracker != "" {
		if filepath.IsAbs(envTracker) {
			return filepath.Clean(envTracker)
		}
		return filepath.Clean(filepath.Join(getRepoRoot(), envTracker))
	}
	dataPath := filepath.Clean(filepath.Join(careerOpsPath, "data", "applications.md"))
	// Fall back ONLY when data/applications.md is genuinely absent. Any other
	// stat failure means the canonical tracker IS there and could not be
	// examined, and falling back then sends the reader to a legacy path that
	// usually does not exist — so a permission error on the real tracker
	// surfaced as "could not find applications.md", the same mix-up this change
	// removes one step later in ParseApplications.
	if _, err := os.Stat(dataPath); err == nil {
		return dataPath
	} else if !errors.Is(err, fs.ErrNotExist) {
		// Returned as the resolved path so the caller's own read reports the
		// real error against the real file, rather than this function inventing
		// a second error channel for a path it only computes.
		return dataPath
	}
	return filepath.Clean(filepath.Join(careerOpsPath, "applications.md"))
}

// reportHeaderBytes is how much of a report the URL enrichment scans.
const reportHeaderBytes = 1000

// readFileHead returns at most the first n bytes of the file at path. A file
// shorter than n is returned whole.
func readFileHead(path string, n int) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, n)
	read, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, err
	}
	return buf[:read], nil
}

// foldScoreText turns a score's fullwidth digits, dot and comma (a CJK keyboard,
// or a paste from Word) into ASCII: the characters foldScoreText() in
// tracker-parse.mjs folds, and no others. NFKC would also read "4²/5" as 42.
func foldScoreText(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r >= '\uFF10' && r <= '\uFF19':
			return r - '\uFF10' + '0'
		case r == '\uFF0E':
			return '.'
		case r == '\uFF0C':
			return ','
		}
		return r
	}, s)
}

// ParseApplications reads applications.md and returns parsed applications.
//
// The error is returned rather than folded into a nil slice because absent and
// unreadable are different facts and the callers need to tell them apart. A
// tracker that is not there yet is a first run; one that cannot be opened is
// the user's whole pipeline being inaccessible, and reporting that as "no
// applications" both loses the pipeline and makes ComputeProgressMetrics
// report the search as failing (every rate falls to 0% and renders red).
//
// Callers should branch on errors.Is(err, fs.ErrNotExist). Same rule the rest
// of the project follows for user-layer reads: ENOENT is the only failure that
// legitimately means empty.
func ParseApplications(careerOpsPath string) ([]model.CareerApplication, error) {
	filePath := resolveTrackerPath(careerOpsPath)
	content, err := os.ReadFile(filePath)
	if err != nil {
		return nil, fmt.Errorf("read tracker %s: %w", filePath, err)
	}

	lines := strings.Split(string(content), "\n")
	apps := make([]model.CareerApplication, 0)
	num := 0

	// Map columns by header name rather than fixed position, so a customized or
	// reordered tracker (e.g. an inserted Location column) does not desync the
	// reader. Falls back to the legacy fixed layout when no header is present.
	// This matches the Node tracker tooling, which became header-aware in #954.
	cols := resolveTrackerColumns(lines)
	width := trackerRowWidth(cols)
	tableWidth := trackerTableWidth(lines, cols)

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "# ") || reSeparatorRow.MatchString(line) || strings.HasPrefix(line, "| #") {
			continue
		}
		if !strings.HasPrefix(line, "|") {
			continue
		}
		// A recognized header can start with any column (or Num instead of #).
		// Use the same full-schema check as column detection, never a lone label.
		if detectTrackerColumns([]string{line}) != nil {
			continue
		}

		// The untrimmed line: in a tab-delimited row a tab at the end opens an
		// empty last cell, and trimming it would leave the row one cell short.
		fields := splitTrackerRow(rawLine)
		// A complete row has a cell for every column the header maps, as
		// parseTrackerRow in tracker-parse.mjs requires. The guard was a fixed 8,
		// which got both directions wrong: a tracker narrower than that (a
		// 7-column `# … Status | Report` layout the header detection accepts)
		// lost every row and read as an empty pipeline with no error, and a row
		// missing an interior cell under a wider header was read with every
		// later column shifted one to the left.
		if len(fields) < width {
			continue
		}
		// Complete only with its empty last cells, and holding a cell too many: a
		// stray tab in Notes moved every later column. parseTrackerRow folds that
		// cell back into Notes and set-status.mjs writes at the folded place, so
		// the row is not guessed at here. With Notes last nothing has moved.
		if notesAt, ok := cols["notes"]; ok && notesAt < width-1 && len(fields) > width && len(splitTrackerRow(line)) < width {
			continue
		}
		fields = foldNotesPipes(fields, cols, tableWidth)
		// Read the # cell before sanitizing. SanitizeTerminalText deletes control
		// characters, so a cell of `3<US>2` would sanitize to `32` and the write
		// would land on whichever row genuinely holds 32. Sanitization still
		// applies to every cell that gets displayed.
		rawNumber := ""
		if idx, ok := cols["num"]; ok && idx >= 0 && idx < len(fields) {
			rawNumber = fields[idx]
		}
		for i, field := range fields {
			fields[i] = SanitizeTerminalText(field)
		}

		at := func(name string) string {
			if idx, ok := cols[name]; ok && idx >= 0 && idx < len(fields) {
				return fields[idx]
			}
			return ""
		}

		num++
		trackerNumber := num
		missingNumber := rawNumber == "" || strings.IndexFunc(rawNumber, func(r rune) bool { return r < '0' || r > '9' }) >= 0
		if parsedNumber, err := strconv.Atoi(rawNumber); err == nil && !missingNumber {
			trackerNumber = parsedNumber
		} else {
			missingNumber = true
		}
		app := model.CareerApplication{
			Number:               trackerNumber,
			TrackerNumberMissing: missingNumber,
			Date:                 at("date"),
			Company:              at("company"),
			Role:                 at("role"),
			JobURL:               trackerPostingURL(at("url")),
			Status:               at("status"),
			HasPDF:               strings.Contains(at("pdf"), "\u2705"),
			Location:             CanonicalizeLocation(at("location")),
		}

		// Parse score from the Score column. Bold marks are dropped, a decimal comma
		// is read as a dot and fullwidth digits as ASCII, as parseScore() in
		// tracker-parse.mjs does. That one takes the first number wherever it stands,
		// so "-/5" is a 5 there; here it is no score.
		app.ScoreRaw = at("score")
		scoreText := strings.TrimSpace(strings.ReplaceAll(foldScoreText(app.ScoreRaw), "**", ""))
		sm := reScoreValue.FindStringSubmatch(scoreText)
		if sm == nil {
			sm = reScoreAlone.FindStringSubmatch(scoreText)
		}
		if sm != nil {
			if score, err := strconv.ParseFloat(strings.Replace(sm[1], ",", ".", 1), 64); err == nil {
				app.Score = score
				app.HasScore = true
			}
		}

		// Parse report link. Tracker links are written relative to the
		// tracker file itself (e.g. ../reports/... when the tracker lives in
		// data/), so resolve against the tracker's directory and normalize
		// back to a careerOpsPath-relative path, which is what every
		// consumer joins against. Legacy root-relative links are kept as a
		// fallback when the resolved file does not exist.
		if link, ok := firstNumberedLink(at("report")); ok {
			app.ReportNumber = link.label
			app.ReportPath = resolveReportPath(careerOpsPath, filePath, link.target)
		}

		// Notes column, when present.
		app.Notes = at("notes")

		// Lift location / work mode / pay / last-contact out of the notes free-text
		deriveNoteFields(&app)

		apps = append(apps, app)
	}

	// Enrich with job URLs using the tracker URL as tier zero, followed by the
	// legacy 5-tier strategy for trackers that predate the URL column:
	// 0. URL column in the tracker
	// 1. **URL:** field in report header (newest reports)
	// 2. **Batch ID:** in report -> batch-input.tsv URL lookup
	// 3. report_num -> batch-state completed mapping (legacy)
	// 4. scan-history.tsv (pipeline scan entries matched by company+role)
	// 5. company name fallback from batch-input.tsv
	inputPath := batchFilePath(careerOpsPath, "batch-input.tsv")
	statePath := batchFilePath(careerOpsPath, "batch-state.tsv")
	batchURLs := loadBatchInputURLs(inputPath)
	reportNumURLs := loadJobURLs(inputPath, statePath)

	for i := range apps {
		if apps[i].JobURL != "" {
			continue
		}
		if apps[i].ReportPath == "" {
			continue
		}
		fullReport := filepath.Join(careerOpsPath, apps[i].ReportPath)
		// Only the header (first 1000 bytes) is scanned, so only that much is
		// read. This runs on every reload, including after each status change,
		// and reading whole reports to keep 1000 bytes of each scaled with the
		// size of every report behind a URL-less row.
		headerBytes, err := readFileHead(fullReport, reportHeaderBytes)
		if err != nil {
			continue
		}
		header := string(headerBytes)

		// Strategy 1: **URL:** in report
		if m := reReportURL.FindStringSubmatch(header); m != nil {
			apps[i].JobURL = m[1]
			continue
		}

		// Strategy 2: **Batch ID:** -> batch-input.tsv
		if m := reBatchID.FindStringSubmatch(header); m != nil {
			if url, ok := batchURLs[m[1]]; ok {
				apps[i].JobURL = url
				continue
			}
		}

		// Strategy 3: report_num -> batch-state completed mapping
		if reportNumURLs != nil {
			if url, ok := reportNumURLs[apps[i].ReportNumber]; ok {
				apps[i].JobURL = url
				continue
			}
		}
	}

	// Strategy 4: scan-history.tsv (pipeline scan entries matched by company+role)
	enrichFromScanHistory(careerOpsPath, apps)

	// Strategy 5: company name fallback from batch-input.tsv
	enrichAppURLsByCompany(inputPath, apps)

	return apps, nil
}

// batchFilePath returns where to read one of batch/batch-runner.sh's files,
// batch-input.tsv or batch-state.tsv.
//
// The runner keeps both beside itself in the checkout, even when
// CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR or a .career-ops-data marker put the
// data root somewhere else (#5115, #5116). Reading them only from the data
// root found nothing under that layout, so rows that rely on the batch tiers
// lost their job URL. The checkout's copy wins when it exists. Only when it
// does not exist is the data root's used, which covers files kept there by
// hand and the case where no checkout can be found. Any other stat error
// keeps the checkout path, so the read fails instead of picking up an older
// copy from the data root. In the default layout both are the same file.
//
// A FindRepoRoot error is not reported here: main.go already warns about it
// at startup, and the data root is the path this read used before.
func batchFilePath(careerOpsPath, name string) string {
	if root, err := FindRepoRoot(); err == nil && root != "" {
		checkoutPath := filepath.Join(root, "batch", name)
		if _, statErr := os.Stat(checkoutPath); !errors.Is(statErr, fs.ErrNotExist) {
			return checkoutPath
		}
	}
	return filepath.Join(careerOpsPath, "batch", name)
}

// loadBatchInputURLs reads batch-input.tsv and returns a map of batch ID -> job URL.
func loadBatchInputURLs(inputPath string) map[string]string {
	inputData, err := os.ReadFile(inputPath)
	if err != nil {
		return nil
	}
	result := make(map[string]string)
	for _, line := range strings.Split(string(inputData), "\n") {
		fields := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(fields) < 4 || fields[0] == "id" {
			continue
		}
		id := fields[0]
		notes := fields[3]
		// Extract real job URL from notes: "Title @ Company | Match% | https://actual-url"
		if idx := strings.LastIndex(notes, "| "); idx >= 0 {
			u := strings.TrimSpace(notes[idx+2:])
			if strings.HasPrefix(u, "http") {
				result[id] = u
				continue
			}
		}
		// Fallback: use JackJill URL
		if strings.HasPrefix(fields[1], "http") {
			result[id] = fields[1]
		}
	}
	return result
}

// batchEntry holds parsed data from batch-input.tsv.
type batchEntry struct {
	id      string
	url     string
	company string
	role    string
}

// loadJobURLs reads batch TSV files and returns a map of report_num -> job URL.
// Uses two strategies: (1) report_num mapping for completed jobs, (2) company name
// matching as fallback for failed/missing jobs.
func loadJobURLs(inputPath, statePath string) map[string]string {
	// Read batch-input.tsv: id \t url \t source \t notes
	inputData, err := os.ReadFile(inputPath)
	if err != nil {
		return nil
	}

	// Parse batch-input: extract job URL, company, and role from notes
	entries := make(map[string]batchEntry) // keyed by id
	for _, line := range strings.Split(string(inputData), "\n") {
		fields := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(fields) < 4 || fields[0] == "id" {
			continue
		}
		e := batchEntry{id: fields[0]}
		notes := fields[3]

		// Extract URL from notes: "Title @ Company | Match% | https://actual-url"
		if idx := strings.LastIndex(notes, "| "); idx >= 0 {
			u := strings.TrimSpace(notes[idx+2:])
			if strings.HasPrefix(u, "http") {
				e.url = u
			}
		}
		// Fallback: use JackJill URL from field 1
		if e.url == "" && strings.HasPrefix(fields[1], "http") {
			e.url = fields[1]
		}

		// Extract company and role: "Role @ Company | Match% | URL"
		notesPart := notes
		if pipeIdx := strings.Index(notesPart, " | "); pipeIdx >= 0 {
			notesPart = notesPart[:pipeIdx]
		}
		if atIdx := strings.LastIndex(notesPart, " @ "); atIdx >= 0 {
			e.role = strings.TrimSpace(notesPart[:atIdx])
			e.company = strings.TrimSpace(notesPart[atIdx+3:])
		}

		if e.url != "" {
			entries[fields[0]] = e
		}
	}

	// Read batch-state.tsv: id \t url \t status \t ... \t report_num \t ...
	stateData, err := os.ReadFile(statePath)
	if err != nil {
		return nil
	}

	// Strategy 1: map report_num -> URL only for COMPLETED jobs
	reportToURL := make(map[string]string)
	for _, line := range strings.Split(string(stateData), "\n") {
		fields := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(fields) < 6 || fields[0] == "id" {
			continue
		}
		id := fields[0]
		status := fields[2]
		reportNum := fields[5]
		if status != "completed" || reportNum == "" || reportNum == "-" {
			continue
		}
		if e, ok := entries[id]; ok {
			reportToURL[reportNum] = e.url
			if len(reportNum) < 3 {
				reportToURL[fmt.Sprintf("%03s", reportNum)] = e.url
			}
		}
	}

	return reportToURL
}

// enrichFromScanHistory fills JobURL from scan-history.tsv by matching company name.
func enrichFromScanHistory(careerOpsPath string, apps []model.CareerApplication) {
	scanPath := filepath.Join(careerOpsPath, "scan-history.tsv")
	scanData, err := os.ReadFile(scanPath)
	if err != nil {
		return
	}

	// Build company -> URL index from scan-history
	type scanEntry struct {
		url     string
		company string
		title   string
	}
	byCompany := make(map[string][]scanEntry)
	for _, line := range strings.Split(string(scanData), "\n") {
		fields := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(fields) < 5 || fields[0] == "url" {
			continue
		}
		url := fields[0]
		company := fields[4]
		title := fields[3]
		if url == "" || !strings.HasPrefix(url, "http") {
			continue
		}
		key := normalizeCompany(company)
		byCompany[key] = append(byCompany[key], scanEntry{url: url, company: company, title: title})
	}

	for i := range apps {
		if apps[i].JobURL != "" {
			continue
		}
		key := normalizeCompany(apps[i].Company)
		matches := byCompany[key]
		if len(matches) == 1 {
			apps[i].JobURL = matches[0].url
		} else if len(matches) > 1 {
			// Multiple entries: pick best role match
			appRole := strings.ToLower(apps[i].Role)
			best := matches[0].url
			bestScore := 0
			for _, m := range matches {
				score := 0
				mTitle := strings.ToLower(m.title)
				for _, word := range strings.Fields(appRole) {
					if len(word) > 2 && strings.Contains(mTitle, word) {
						score++
					}
				}
				if score > bestScore {
					bestScore = score
					best = m.url
				}
			}
			apps[i].JobURL = best
		}
	}
}

// normalizeCompany strips common suffixes and lowercases a company name.
func normalizeCompany(name string) string {
	// Commas and trailing dots are punctuation around the legal suffix, so
	// "Acme, Inc." and "Acme Inc" name the same company.
	words := strings.Fields(strings.ToLower(strings.ReplaceAll(name, ",", " ")))
	for len(words) > 1 {
		last := strings.TrimRight(words[len(words)-1], ".")
		if !companySuffixes[last] {
			break
		}
		words = words[:len(words)-1]
	}
	return strings.TrimRight(strings.Join(words, " "), ".")
}

// companySuffixes are legal-form and generic trailing words that differ
// between a tracker row and a batch or scan entry for the same company.
var companySuffixes = map[string]bool{
	"inc": true, "llc": true, "ltd": true, "corp": true, "corporation": true,
	"technologies": true, "technology": true, "group": true, "co": true,
}

// enrichAppURLsByCompany fills in JobURL for apps that didn't get one via report_num mapping.
// It matches by company name from batch-input.tsv notes.
func enrichAppURLsByCompany(inputPath string, apps []model.CareerApplication) {
	inputData, err := os.ReadFile(inputPath)
	if err != nil {
		return
	}

	// Build company -> []entry index
	type entry struct {
		role string
		url  string
	}
	byCompany := make(map[string][]entry)
	for _, line := range strings.Split(string(inputData), "\n") {
		fields := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(fields) < 4 || fields[0] == "id" {
			continue
		}
		notes := fields[3]
		var url string
		if idx := strings.LastIndex(notes, "| "); idx >= 0 {
			u := strings.TrimSpace(notes[idx+2:])
			if strings.HasPrefix(u, "http") {
				url = u
			}
		}
		if url == "" && strings.HasPrefix(fields[1], "http") {
			url = fields[1]
		}
		if url == "" {
			continue
		}
		notesPart := notes
		if pipeIdx := strings.Index(notesPart, " | "); pipeIdx >= 0 {
			notesPart = notesPart[:pipeIdx]
		}
		if atIdx := strings.LastIndex(notesPart, " @ "); atIdx >= 0 {
			role := strings.TrimSpace(notesPart[:atIdx])
			company := strings.TrimSpace(notesPart[atIdx+3:])
			key := normalizeCompany(company)
			byCompany[key] = append(byCompany[key], entry{role: role, url: url})
		}
	}

	for i := range apps {
		if apps[i].JobURL != "" {
			continue
		}
		key := normalizeCompany(apps[i].Company)
		matches := byCompany[key]
		if len(matches) == 1 {
			apps[i].JobURL = matches[0].url
		} else if len(matches) > 1 {
			// Multiple entries for same company: pick best role match
			appRole := strings.ToLower(apps[i].Role)
			best := matches[0].url
			bestScore := 0
			for _, m := range matches {
				score := 0
				mRole := strings.ToLower(m.role)
				// Count matching words
				for _, word := range strings.Fields(appRole) {
					if len(word) > 2 && strings.Contains(mRole, word) {
						score++
					}
				}
				if score > bestScore {
					bestScore = score
					best = m.url
				}
			}
			apps[i].JobURL = best
		}
	}
}

// ComputeMetrics calculates aggregate metrics from applications.
func ComputeMetrics(apps []model.CareerApplication) model.PipelineMetrics {
	m := model.PipelineMetrics{
		Total:    len(apps),
		ByStatus: make(map[string]int),
	}

	var totalScore float64
	var scored int

	for _, app := range apps {
		status := NormalizeStatus(app.Status)
		m.ByStatus[status]++

		if app.Score > 0 {
			totalScore += app.Score
			scored++
			if app.Score > m.TopScore {
				m.TopScore = app.Score
			}
		}
		if app.HasPDF {
			m.WithPDF++
		}
		if status != "skip" && status != "rejected" && status != "timeout" && status != "offline" && status != "discarded" {
			m.Actionable++
		}
	}

	if scored > 0 {
		m.AvgScore = totalScore / float64(scored)
	}

	return m
}

// NormalizeStatus normalizes raw status text to a canonical form.
// Aliases match templates/states.yml, which Node and web load directly. Keep
// them in sync; TestNormalizeStatusCoversStatesYAML fails on a states.yml
// spelling this function resolves differently, and test-all.mjs guards the
// other direction (no literal here that states.yml has never heard of).
func NormalizeStatus(raw string) string {
	// Strip markdown bold and trailing dates
	s := strings.ReplaceAll(raw, "**", "")
	// A date before or after the state, as stripStatusDecoration() in
	// tracker-utils.mjs removes it. Only a bare ` 2026-…` was cut before, so
	// `Offer (2026-09-03)` or `Hired, 2026-09-03` reached the exact-match
	// aliases below with the date still on and came back unknown, where every
	// Node reader saw Offer or Hired.
	s = reLeadingStatusDate.ReplaceAllString(strings.TrimSpace(s), "")
	s = reTrailingStatusDate.ReplaceAllString(s, "")
	// Compose before matching so a decomposed accent (NFD, what macOS writes)
	// lands on the same literal as the composed one states.yml spells, the way
	// foldStatusInput() and the web reader NFKC the same cell.
	s = strings.TrimSpace(strings.ToLower(norm.NFKC.String(s)))
	// Strip trailing date (e.g., "aplicado 2026-03-12")
	if idx := strings.Index(s, " 202"); idx > 0 {
		s = strings.TrimSpace(s[:idx])
	}
	// `Contestada-2026-01-02` joins the date with a hyphen, where the cut above
	// finds no space, so the whole cell reached the alias match and came back
	// unknown: the dashboard then dropped it from the responded and active
	// counts (#8820).
	if loc := reJoinedStatusDate.FindStringIndex(s); loc != nil && loc[0] > 0 {
		s = strings.TrimSpace(s[:loc[0]])
	}

	// `Contestada - 2026-05-01` leaves a dangling dash once the date is cut.
	dashedBase := strings.TrimSpace(strings.TrimSuffix(s, "-"))
	switch {
	// Most restrictive first — accepts English, Spanish, Turkish, Chinese and French
	case s == "hired" || s == "contratado" || s == "contratada" || s == "accepted" || s == "accept" || s == "kabul edildi" || s == "kabul_edildi" || s == "işe alındı" || s == "ise alindi" || s == "işe alindi" || s == "已入职" || s == "已入職" || s == "embauché" || s == "embauchée" || s == "embauche" || s == "embauchee":
		return "hired"
	case strings.Contains(s, "no aplicar") || strings.Contains(s, "no_aplicar") || s == "skip" || s == "monitor" || strings.Contains(s, "geo blocker") || strings.Contains(s, "geo_blocker") || strings.Contains(s, "uygun değil") || strings.Contains(s, "uygun_değil") || strings.Contains(s, "uygun degil") || strings.Contains(s, "uygun_degil") || s == "不投" || s == "跳过" || s == "跳過" || s == "ne pas postuler":
		return "skip"
	case strings.Contains(s, "interview") || strings.Contains(s, "entrevista") || strings.Contains(s, "mülakat") || strings.Contains(s, "mulakat") || s == "面试" || s == "面試" || s == "entretien":
		return "interview"
	case s == "assessment" || s == "screening" || s == "online assessment" || s == "online_assessment" || s == "online screening" || s == "笔试" || s == "测评" || s == "筆試" || s == "測評" || s == "test technique":
		return "assessment"
	case s == "offer" || strings.Contains(s, "oferta") || strings.Contains(s, "teklif") || s == "录用" || s == "錄用" || s == "offre":
		return "offer"
	case strings.Contains(s, "responded") || strings.Contains(s, "respondido") || dashedBase == "respondida" || dashedBase == "contestada" || strings.Contains(s, "yanıt verildi") || strings.Contains(s, "yanıt_verildi") || strings.Contains(s, "yanit verildi") || strings.Contains(s, "yanit_verildi") || s == "已回复" || s == "已回覆" || s == "répondu" || s == "repondu":
		return "responded"
	case strings.Contains(s, "applied") || strings.Contains(s, "aplicado") || s == "enviada" || s == "aplicada" || s == "sent" || strings.Contains(s, "başvuruldu") || strings.Contains(s, "basvuruldu") || s == "已投递" || s == "已申请" || s == "已投遞" || s == "已申請" || s == "postulé" || s == "postulée" || s == "postule" || s == "postulee" || s == "candidature envoyée" || s == "candidature envoyee":
		return "applied"
	case strings.Contains(s, "rejected") || strings.Contains(s, "rechazado") || s == "rechazada" || strings.Contains(s, "reddedildi") || s == "已拒绝" || s == "被拒" || s == "已拒絕" || s == "refusé" || s == "refusée" || s == "refuse" || s == "refusee" || s == "rejeté" || s == "rejetée" || s == "rejete" || s == "rejetee":
		return "rejected"
	case s == "timeout" || s == "timed_out" || s == "timed out" || s == "no_response" || s == "no response" || s == "no_reply" || s == "no reply" || s == "sin respuesta" || s == "已超时" || s == "已超時" || s == "超时" || s == "超時" || s == "sans réponse" || s == "sans_reponse" || s == "yanıt yok" || s == "yanit_yok" || s == "yanit yok":
		return "timeout"
	case s == "offline" || s == "closed" || s == "expired" || s == "position closed" || s == "posting_closed" || s == "posting closed" || s == "已下线" || s == "已下線" || s == "下线" || s == "下線" || s == "offre fermée" || s == "offre_fermee":
		return "offline"
	case s == "lapsed" || strings.Contains(s, "discarded") || strings.Contains(s, "descartado") || s == "descartada" || s == "cerrada" || s == "cancelada" ||
		strings.HasPrefix(s, "duplicado") || strings.HasPrefix(s, "dup") || strings.Contains(s, "iptal edildi") || strings.Contains(s, "iptal_edildi") || strings.Contains(s, "ıptal edildi") || strings.Contains(s, "ıptal_edildi") || s == "已放弃" || s == "放弃" || s == "已关闭" || s == "已放棄" || s == "放棄" || s == "已關閉" || s == "abandonné" || s == "abandonnée" || s == "abandonne" || s == "abandonnee":
		return "discarded"
	case strings.Contains(s, "speculative") || s == "spec" || s == "gambit":
		return "speculative"
	case strings.Contains(s, "evaluated") || strings.Contains(s, "evaluada") || dashedBase == "evaluado" || s == "condicional" || s == "hold" || s == "evaluar" || s == "verificar" || strings.Contains(s, "değerlendirildi") || strings.Contains(s, "degerlendirildi") || s == "已评估" || s == "已評估" || s == "évalué" || s == "évaluée" || s == "evalue" || s == "evaluee":
		return "evaluated"
	default:
		return s
	}
}

// LoadReportSummary extracts key fields from a report file.
func LoadReportSummary(careerOpsPath, reportPath string) (archetype, tldr, remote, comp string) {
	fullPath := filepath.Join(careerOpsPath, reportPath)
	content, err := os.ReadFile(fullPath)
	if err != nil {
		return
	}
	text := string(content)

	if m := reArchetype.FindStringSubmatch(text); m != nil {
		archetype = cleanTableCell(m[1])
	} else if m := reArchetypeColon.FindStringSubmatch(text); m != nil {
		archetype = cleanTableCell(m[1])
	} else if m := reArchetypeYAML.FindStringSubmatch(text); m != nil {
		archetype = strings.TrimSpace(m[1])
	}

	// Try table-format TL;DR first (most reports), then colon format
	if m := reTlDr.FindStringSubmatch(text); m != nil {
		tldr = cleanTableCell(m[1])
	} else if m := reTlDrColon.FindStringSubmatch(text); m != nil {
		tldr = cleanTableCell(m[1])
	}

	if m := reRemote.FindStringSubmatch(text); m != nil {
		remote = cleanTableCell(m[1])
	} else if m := reRemoteColon.FindStringSubmatch(text); m != nil {
		remote = cleanTableCell(m[1])
	}

	if m := reComp.FindStringSubmatch(text); m != nil {
		comp = cleanTableCell(m[1])
	} else if m := reCompColon.FindStringSubmatch(text); m != nil {
		comp = cleanTableCell(m[1])
	}

	archetype = SanitizeTerminalText(archetype)
	tldr = SanitizeTerminalText(tldr)
	remote = SanitizeTerminalText(remote)
	comp = SanitizeTerminalText(comp)

	// Truncate long fields by characters, not bytes: a byte cut splits a
	// multi-byte character and stops non-Latin text at half the length.
	if r := []rune(tldr); len(r) > 120 {
		tldr = string(r[:117]) + "..."
	}

	return
}

// splitTrackerRow splits a tracker table line into trimmed cell values, using
// the same delimiter logic as ParseApplications: a mixed "| " + tab-separated
// body, or a pure pipe-delimited row. Field 0 is the first real column (num), so
// the returned indices match the legacy layout (Status is field 5).
//
// A line is tab-delimited only when it holds a tab and at most two pipes, as in
// tracker-parse.mjs trackerRowSeparator. In a pipe table a tab is note text that
// set-status.mjs --note keeps verbatim, not a column delimiter.
// test-fixtures/tracker-row-split-parity.json pins both readers to one table.
//
// Pass the line as read from the file: in a tab-delimited row a tab at the end
// opens an empty last cell. Two shapes are trimmed at both ends, so the tab there
// opens no cell: a tab right after the opening pipe, and a row with a second pipe.
// tracker-parse.mjs reads no cell behind a closing pipe and keeps a stray one in
// its cell, so set-status.mjs could not address a row complete only with that tab.
func splitTrackerRow(line string) []string {
	spaceNotTab := func(r rune) bool { return r != '\t' && unicode.IsSpace(r) }
	line = strings.TrimRightFunc(strings.TrimLeftFunc(line, unicode.IsSpace), spaceNotTab)
	var fields []string
	if strings.Contains(line, "\t") && strings.Count(line, "|") <= 2 {
		// Mixed format: starts with "| " then tab-separated.
		line = strings.TrimPrefix(line, "|")
		if strings.HasPrefix(strings.TrimLeftFunc(line, spaceNotTab), "\t") ||
			strings.Contains(line, "|") {
			line = strings.TrimSpace(line)
		}
		for _, p := range strings.Split(line, "\t") {
			fields = append(fields, strings.TrimSpace(strings.Trim(p, "|")))
		}
	} else {
		// Pure pipe format. Only the two outer pipes come off: in a row ending in
		// `||` the first of them closes an empty last cell, which parseTrackerRow
		// keeps and the width guard counts.
		line = strings.TrimSpace(line)
		line = strings.TrimSuffix(strings.TrimPrefix(line, "|"), "|")
		for _, p := range strings.Split(line, "|") {
			fields = append(fields, strings.TrimSpace(p))
		}
	}
	return fields
}

// trackerPostingURL is a row's JobURL from its tracker URL cell: the posting
// URL the cell names, or "" when it names none — a "—"/"N/A" placeholder (the
// tracker's empty-cell marker, which a hand-added row carries; "N/A" for a
// recruiter-sourced role), or a local:jds/ pointer.
//
// extractCellURL returns such a cell verbatim, as Node's extractCellUrl does;
// Node's consumers then key it through normalizeUrl, which yields nothing for
// a placeholder. Here the consumers only ask whether JobURL is empty: every
// enrichment tier below runs only for an empty JobURL, so a "—" skipped the
// report's own **URL:** header and the history tiers, and the pipeline's open
// action handed "—" to the platform opener. Only an absolute http(s) URL with a
// host is a posting URL, the same test the viewer's isWebURL applies.
func trackerPostingURL(cell string) string {
	value := extractCellURL(cell)
	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return ""
	}
	return value
}

// extractCellURL returns the posting URL a tracker URL cell points at, in
// either written form: the href of the first http(s) markdown link, or the cell
// verbatim when it holds none (a bare URL on an older tracker, or a "—"/"N/A"
// placeholder, which trackerPostingURL drops before it reaches JobURL).
//
// This is a PORT of extractCellUrl / parseMarkdownLinks / markdownLinkDestination
// in tracker-parse.mjs, not an approximation of it. It used to be two regexes,
// and they disagreed with Node at the edges: a hand-edited cell holding two
// adjacent links read as one malformed URL spanning both. The JobURL tier and
// merge-tracker's dedup key must agree on a row's URL, so the boundary rules —
// first link wins, balanced parentheses kept, `[`/`]` allowed in the
// destination, the same escapes undone — are the same code, not a lookalike.
//
// This reader is tier 0 of the JobURL enrichment chain since #3452, and a
// markdown-wrapped cell it could not read would not error — it would look like
// a row with no URL and silently fall through to the report/scan-history tiers,
// which resolve a DIFFERENT posting often enough to matter.
func extractCellURL(cellValue string) string {
	value := strings.TrimSpace(cellValue)
	if value == "" {
		return ""
	}
	for _, link := range parseMarkdownLinks(value) {
		target := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(link.target), "<"), ">")
		lower := strings.ToLower(target)
		if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
			return target
		}
	}
	return value
}

type markdownLink struct {
	label  string
	target string
}

// firstNumberedLink returns the first link in a Report cell whose label is a
// report number (`[61](../reports/061-….md)`). It walks parseMarkdownLinks so
// a target with parentheses, such as `001-acme-(berlin)-….md`, survives whole
// (career-ops-hq/career-ops#5482).
func firstNumberedLink(cell string) (markdownLink, bool) {
	for _, link := range parseMarkdownLinks(cell) {
		if reReportLabel.MatchString(link.label) {
			return link, true
		}
	}
	return markdownLink{}, false
}

// parseMarkdownLinks returns every markdown link in value, in order. Mirrors
// parseMarkdownLinks in tracker-parse.mjs: the label ends at the first
// unescaped `]`, it must be followed directly by `(`, and the destination runs
// to the `)` that balances it, so `(remote)` inside a href survives whole.
// Works on runes; every delimiter involved is ASCII.
func parseMarkdownLinks(value string) []markdownLink {
	r := []rune(value)
	var links []markdownLink
	cursor := 0
	for cursor < len(r) {
		labelStart := -1
		for i := cursor; i < len(r); i++ {
			if r[i] == '[' {
				labelStart = i
				break
			}
		}
		if labelStart == -1 {
			break
		}
		labelEnd := -1
		for i := labelStart + 1; i < len(r); i++ {
			if r[i] == '\\' {
				i++
			} else if r[i] == ']' {
				labelEnd = i
				break
			}
		}
		if labelEnd == -1 || labelEnd+1 >= len(r) || r[labelEnd+1] != '(' {
			cursor = labelStart + 1
			continue
		}
		depth, linkEnd := 1, -1
		for i := labelEnd + 2; i < len(r); i++ {
			if r[i] == '\\' {
				i++
			} else if r[i] == '(' {
				depth++
			} else if r[i] == ')' {
				depth--
				if depth == 0 {
					linkEnd = i
					break
				}
			}
		}
		if linkEnd == -1 {
			cursor = labelStart + 1
			continue
		}
		if target, ok := markdownLinkDestination(string(r[labelEnd+2 : linkEnd])); ok {
			links = append(links, markdownLink{label: string(r[labelStart+1 : labelEnd]), target: target})
		}
		cursor = linkEnd + 1
	}
	return links
}

// markdownLinkDestination extracts the destination from the text between `](`
// and its balancing `)`: an angle-bracketed `<...>` form, or the run up to the
// first whitespace outside parentheses. Mirrors markdownLinkDestination in
// tracker-parse.mjs, including undoing the same escapes.
func markdownLinkDestination(raw string) (string, bool) {
	r := []rune(strings.TrimLeftFunc(raw, unicode.IsSpace))
	if len(r) > 0 && r[0] == '<' {
		for i := 1; i < len(r); i++ {
			if r[i] == '\\' {
				i++
			} else if r[i] == '>' {
				return reMarkdownDestEscape.ReplaceAllString(string(r[1:i]), "$1"), true
			}
		}
		return "", false
	}
	depth, end := 0, len(r)
	for i := 0; i < len(r); i++ {
		switch {
		case r[i] == '\\':
			i++
		case r[i] == '(':
			depth++
		case r[i] == ')' && depth > 0:
			depth--
		case unicode.IsSpace(r[i]) && depth == 0:
			end = i
		}
		if end != len(r) {
			break
		}
	}
	destination := strings.TrimSpace(string(r[:end]))
	if destination == "" {
		return "", false
	}
	return reMarkdownDestEscape.ReplaceAllString(destination, "$1"), true
}

// trackerHeaderAliases maps a lowercased header cell to a canonical field name.
// Mirrors tracker-aliases.json, which Node and web load directly. Keep the full
// table in sync; TestTrackerHeaderAliasesMatchSharedJSON guards exact parity.
var trackerHeaderAliases = map[string]string{
	"#": "num", "num": "num",
	"date": "date", "fecha": "date", "datum": "date", "data": "date",
	"dato": "date", "tanggal": "date", "tarih": "date",
	"company": "company", "empresa": "company",
	"firma": "company", "företag": "company", "virksomhed": "company", "virksomhet": "company", "perusahaan": "company",
	"entreprise": "company", "azienda": "company", "şirket": "company",
	"via": "via", "role": "role", "puesto": "role",
	"rolle": "role", "roll": "role", "rola": "role", "vaga": "role", "ruolo": "role", "rol": "role",
	"location": "location", "ort": "location",
	"score": "score", "punteggio": "score", "puan": "score",
	"status": "status", "statut": "status", "stato": "status", "durum": "status",
	"pdf": "pdf", "materials": "pdf", "report": "report", "rapor": "report",
	"apply link": "applylink", "apply": "applylink",
	"follow-up": "followup", "follow up": "followup", "followup": "followup",
	"notes": "notes", "notlar": "notes", "url": "url",
}

// legacyTrackerColumns is the original fixed layout in splitTrackerRow field
// space (num=0 … notes=8), used when no recognizable header row is present.
var legacyTrackerColumns = map[string]int{
	"num": 0, "date": 1, "company": 2, "role": 3, "score": 4,
	"status": 5, "pdf": 6, "report": 7, "notes": 8,
}

// detectTrackerColumns scans for the table header row and maps canonical field
// names to column indices in splitTrackerRow field space. It returns nil unless
// the essential columns are all present, so a stray pipe line cannot yield a
// bogus mapping and the caller falls back to legacyTrackerColumns. Mirrors
// detectColumns in tracker-parse.mjs (#954).
func detectTrackerColumns(lines []string) map[string]int {
	for _, line := range lines {
		if !strings.HasPrefix(strings.TrimSpace(line), "|") {
			continue
		}
		cells := splitTrackerRow(line)
		m := make(map[string]int)
		for i, c := range cells {
			if name, ok := trackerHeaderAliases[norm.NFC.String(strings.ToLower(c))]; ok {
				// Unconditional assign: with a duplicated header name the LAST
				// occurrence wins, matching detectColumns in tracker-parse.mjs
				// (which this function mirrors) — first-wins here made the two
				// runtimes map the same header row differently.
				m[name] = i
			}
		}
		complete := true
		for _, k := range []string{"num", "company", "role", "score", "status"} {
			if _, ok := m[k]; !ok {
				complete = false
				break
			}
		}
		if complete {
			return m
		}
	}
	return nil
}

// trackerRowWidth is how many cells a complete row has under cols: one per
// column up to the highest one mapped. The Go twin of parseTrackerRow's
// dynamic width guard; splitTrackerRow drops the outer pipes, so no edge cells
// are counted.
func trackerRowWidth(cols map[string]int) int {
	width := 0
	for _, idx := range cols {
		if idx+1 > width {
			width = idx + 1
		}
	}
	return width
}

// trackerTableWidth is how many columns the table has: the cells of the header
// cols came from, counting a column no field reads (a user's own Contact). With no
// header it is the width of cols.
func trackerTableWidth(lines []string, cols map[string]int) int {
	for _, line := range lines {
		if detectTrackerColumns([]string{line}) != nil {
			return len(splitTrackerRow(line))
		}
	}
	return trackerRowWidth(cols)
}

// foldNotesPipes joins the extra cells of a row wider than its table back into
// Notes, as parseTrackerRow in tracker-parse.mjs does: a pipe typed into a note
// splits it and moves every column to its right.
//
// A row with one of the cells below right of Notes is returned as it is. A status
// write is addressed and checked with them, and set-status.mjs then writes by
// position in the unfolded line, so folding here would let a write through that is
// refused today and would replace the wrong cell. Company and Role say whose
// unfinished repair a retry finishes (ownedBy).
//
// So is a row whose URL cell would come out of the fold with no link though it has
// one now: the extra cell was most likely typed after the URL. A note with a link
// after its pipe and no posting URL looks the same, and stays split too.
func foldNotesPipes(fields []string, cols map[string]int, tableWidth int) []string {
	notesAt, ok := cols["notes"]
	extra := len(fields) - tableWidth
	if !ok || extra <= 0 {
		return fields
	}
	for _, name := range []string{"num", "status", "report", "company", "role"} {
		if at, ok := cols[name]; ok && at > notesAt {
			return fields
		}
	}
	end := notesAt + extra + 1
	folded := append([]string{}, fields[:notesAt]...)
	folded = append(folded, strings.Join(fields[notesAt:end], " | "))
	folded = append(folded, fields[end:]...)
	if at, ok := cols["url"]; ok && trackerPostingURL(folded[at]) == "" && trackerPostingURL(fields[at]) != "" {
		return fields
	}
	return folded
}

// resolveTrackerColumns returns the header-detected column map, falling back to
// the legacy fixed layout when no header row is found.
func resolveTrackerColumns(lines []string) map[string]int {
	if m := detectTrackerColumns(lines); m != nil {
		return m
	}
	return legacyTrackerColumns
}

func UpdateApplicationStatus(careerOpsPath string, app model.CareerApplication, newStatus string) error {
	return UpdateApplicationStatusAndNotes(careerOpsPath, app, newStatus, "")
}

// trackerIdentity is one way to name a row to set-status.mjs: a selector flag
// and its value. Report numbers and tracker row numbers are two independent
// counters sharing one number space (see set-status.mjs's header), so the flag
// is what states which space the value belongs to — report #32 and row #32 are
// different applications.
type trackerIdentity struct{ flag, value string }

// trackerIdentities returns every identity app carries, the one to write with
// first. A row can carry both: #42 linking report #7 answers to either
// selector, and a pending repair filed under one has to be findable under the
// other once a merge adds a report link to a row that had none.
//
// The report link is preferred: it is the identity a report filename carries.
// A row added without an evaluation has no report link at all (`tracker` mode,
// a backfilled recruiter inbound), and its # cell is then the only identity it
// has. A row whose # cell is a backfill sentinel carries neither, because
// Number is then just its position in the table.
//
// `#0` is refused along with the sentinel: set-status.mjs accepts `--row 0` and
// saves the status, but followup-seed.mjs rejects a non-positive application
// number, so an Applied write would report a partial save that no retry can
// repair. A refusal naming the row is the better failure.
func trackerIdentities(app model.CareerApplication) []trackerIdentity {
	var ids []trackerIdentity
	if app.ReportNumber != "" {
		ids = append(ids, trackerIdentity{"--report-link", app.ReportNumber})
	}
	if !app.TrackerNumberMissing && app.Number > 0 {
		ids = append(ids, trackerIdentity{"--row", strconv.Itoa(app.Number)})
	}
	return ids
}

// trackerSelector returns the flag and value a status write should name app's
// row with: the first of trackerIdentities.
func trackerSelector(app model.CareerApplication) (flag, value string, ok bool) {
	ids := trackerIdentities(app)
	if len(ids) == 0 {
		return "", "", false
	}
	return ids[0].flag, ids[0].value, true
}

// HasTrackerIdentity reports whether a status write can name app's row.
func HasTrackerIdentity(app model.CareerApplication) bool {
	return len(trackerIdentities(app)) > 0
}

// SameTrackerRow reports whether one selector addresses both rows, so a caller
// can find a row again after re-reading the tracker. It compares the identities
// a write could use, not the row's contents — a status write changes Status and
// Notes. A row with no identity matches nothing, including itself.
//
// It intersects the identity SETS rather than comparing the preferred selector
// of each, because the preferred one can change under a row while the row stays
// the same: a merge that attaches report #7 to tracker row #32 moves it from
// `--row 32` to `--report-link 7`, and comparing first-to-first would stop
// recognising the row the cursor was on (#7331 review). The flag is part of each
// key, so `--row 32` and `--report-link 32` are still two different rows.
func SameTrackerRow(a, b model.CareerApplication) bool {
	for _, want := range trackerIdentities(a) {
		for _, got := range trackerIdentities(b) {
			if want == got {
				return true
			}
		}
	}
	return false
}

// UpdateApplicationStatusAndNotes delegates to the canonical writer so status,
// notes, the transition ledger and Applied follow-up seeding share one path.
// Notes use the CLI's idempotent "; " separator; empty notes are unchanged.
// Only the child takes the tracker lock: holding it here would deadlock.
func UpdateApplicationStatusAndNotes(careerOpsPath string, app model.CareerApplication, newStatus, notesAppend string) error {
	if strings.ContainsAny(notesAppend, "|\r\n\t") {
		return fmt.Errorf("notes cannot contain table delimiters or line breaks")
	}
	if !isCanonicalStatusName(newStatus) {
		return fmt.Errorf("unrecognized status: %q", newStatus)
	}
	if !HasTrackerIdentity(app) {
		return fmt.Errorf("application has no tracker identity: no report link, and its # cell is not a positive number — number the row to change its status")
	}
	return runStatusWriter(careerOpsPath, app, newStatus, notesAppend)
}

// IsCanonicalStatusName reports whether status is one of the states.yml
// stages, matched case-insensitively. The pipeline screen uses it to decide
// which rows belong on the OTHER tab.
func IsCanonicalStatusName(status string) bool {
	return isCanonicalStatusName(status)
}

// Reject malformed UI input cheaply; the writer validates against states.yml.
func isCanonicalStatusName(status string) bool {
	switch strings.ToLower(status) {
	case "evaluated", "speculative", "applied", "responded", "assessment", "interview", "offer", "hired", "rejected", "timeout", "offline", "discarded", "skip":
		return true
	}
	return false
}

// cleanTableCell removes trailing pipes and whitespace from a table cell value.
func cleanTableCell(s string) string {
	s = strings.TrimSpace(s)
	s = strings.TrimRight(s, "|")
	return strings.TrimSpace(s)
}

// StatusPriority returns the sort priority for a status (lower = higher priority).
func StatusPriority(status string) int {
	switch NormalizeStatus(status) {
	// Hired sorts first, as in statusGroupOrder (screens/pipeline.go), the
	// order the group headers and the metrics strip use. -1 keeps the other
	// values as they are.
	case "hired":
		return -1
	case "interview":
		return 0
	case "offer":
		return 1
	case "assessment":
		return 2
	case "responded":
		return 3
	case "applied":
		return 4
	case "evaluated":
		return 5
	// Right after evaluated, as in statusGroupOrder.
	case "speculative":
		return 6
	case "skip":
		return 7
	case "rejected":
		return 8
	// A number each, not Rejected's: the grouped view starts a new group at
	// every change of status, so states that tie split each other's groups.
	case "timeout":
		return 9
	case "offline":
		return 10
	case "discarded":
		return 11
	default:
		return 12
	}
}

// ComputeProgressMetrics computes progress-oriented analytics from applications.
func ComputeProgressMetrics(apps []model.CareerApplication, history ...map[int]int) model.ProgressMetrics {
	pm := model.ProgressMetrics{}

	// Count by normalized status
	statusCounts := make(map[string]int)
	var totalScore float64
	var scored int

	for _, app := range apps {
		norm := NormalizeStatus(app.Status)
		statusCounts[norm]++

		if app.Score > 0 {
			totalScore += app.Score
			scored++
			if app.Score > pm.TopScore {
				pm.TopScore = app.Score
			}
		}

		switch norm {
		case "applied", "responded", "assessment", "interview", "offer":
			pm.ActiveApps++
		}
	}

	if scored > 0 {
		pm.AvgScore = totalScore / float64(scored)
	}

	// Funnel: each stage counts all apps that reached at least that stage.
	// An app in "interview" has passed through evaluated -> applied -> responded -> assessment -> interview.
	// "hired" is terminal success and proves every earlier stage (a landed job
	// proves the offer, the interviews, the response, and the submission), so it
	// counts into all four existing funnel tiers — matching computeFunnel() in stats.mjs, the
	// canonical funnel definition, whose docstring already describes this exact
	// math as mirroring this function.
	total := len(apps)
	applied := statusCounts["applied"] + statusCounts["timeout"] + statusCounts["offline"] + statusCounts["responded"] + statusCounts["assessment"] + statusCounts["interview"] + statusCounts["offer"] + statusCounts["hired"] + statusCounts["rejected"]
	responded := statusCounts["responded"] + statusCounts["assessment"] + statusCounts["interview"] + statusCounts["offer"] + statusCounts["hired"] + statusCounts["rejected"]
	assessment := statusCounts["assessment"] + statusCounts["interview"] + statusCounts["offer"] + statusCounts["hired"]
	interview := statusCounts["interview"] + statusCounts["offer"] + statusCounts["hired"]
	offer := statusCounts["offer"] + statusCounts["hired"]
	if len(history) > 0 {
		applied, responded, assessment, interview, offer = 0, 0, 0, 0, 0
		ranks := make(map[int]int)
		var unnumberedRanks []int
		for _, app := range apps {
			if NormalizeStatus(app.Status) == "skip" {
				continue
			}
			rank := funnelRank(app.Status)
			if app.TrackerNumberMissing {
				unnumberedRanks = append(unnumberedRanks, rank)
				continue
			}
			if history[0][app.Number] > rank {
				rank = history[0][app.Number]
			}
			if rank > ranks[app.Number] {
				ranks[app.Number] = rank
			}
		}
		for _, rank := range ranks {
			unnumberedRanks = append(unnumberedRanks, rank)
		}
		for _, rank := range unnumberedRanks {
			if rank >= 1 {
				applied++
			}
			if rank >= 2 {
				responded++
			}
			if rank >= 3 {
				assessment++
			}
			if rank >= 4 {
				interview++
			}
			if rank >= 5 {
				offer++
			}
		}
	}

	// The Progress headline and funnel must report the same historical offers.
	pm.TotalOffers = offer

	// Top stage counts every tracked row, including rows backfilled without a
	// score (#1799) — hence "Tracked", not "Evaluated", which already means both
	// a status value and the Stats screen's scored count.
	pm.FunnelStages = []model.FunnelStage{
		{Label: "Tracked", Count: total, Pct: 100.0},
		{Label: "Applied", Count: applied, Pct: safePct(applied, total)},
		{Label: "Responded", Count: responded, Pct: safePct(responded, applied)},
		{Label: "Assessment", Count: assessment, Pct: safePct(assessment, applied)},
		{Label: "Interview", Count: interview, Pct: safePct(interview, applied)},
		{Label: "Offer", Count: offer, Pct: safePct(offer, applied)},
	}

	// Rates (relative to applied). The denominator travels with them so the
	// renderer can tell an absent rate from a measured 0% — see
	// model.ProgressMetrics.RatesDenominator.
	pm.RatesDenominator = applied
	if applied > 0 {
		pm.ResponseRate = float64(responded) / float64(applied) * 100
		pm.InterviewRate = float64(interview) / float64(applied) * 100
		pm.OfferRate = float64(offer) / float64(applied) * 100
	}

	// Score distribution
	buckets := [5]int{} // 0: 4.5-5.0, 1: 4.0-4.4, 2: 3.5-3.9, 3: 3.0-3.4, 4: <3.0
	for _, app := range apps {
		if app.Score <= 0 {
			continue
		}
		switch {
		case app.Score >= 4.5:
			buckets[0]++
		case app.Score >= 4.0:
			buckets[1]++
		case app.Score >= 3.5:
			buckets[2]++
		case app.Score >= 3.0:
			buckets[3]++
		default:
			buckets[4]++
		}
	}
	pm.ScoreBuckets = []model.ScoreBucket{
		{Label: "4.5-5.0", Count: buckets[0]},
		{Label: "4.0-4.4", Count: buckets[1]},
		{Label: "3.5-3.9", Count: buckets[2]},
		{Label: "3.0-3.4", Count: buckets[3]},
		{Label: "  <3.0", Count: buckets[4]},
	}

	// Weekly activity: group by ISO week from the Date field and show the eight
	// calendar weeks that end with the latest dated week. A week with no
	// applications stays in the list with a zero count, so a quiet week reads as
	// a gap instead of vanishing and joining its neighbours.
	weekCounts := make(map[string]int)
	var latest time.Time
	for _, app := range apps {
		if app.Date == "" {
			continue
		}
		t, err := time.Parse("2006-01-02", app.Date)
		if err != nil {
			continue
		}
		year, week := t.ISOWeek()
		weekCounts[fmt.Sprintf("%d-W%02d", year, week)]++
		if t.After(latest) {
			latest = t
		}
	}
	if !latest.IsZero() {
		for i := 7; i >= 0; i-- {
			year, week := latest.AddDate(0, 0, -7*i).ISOWeek()
			key := fmt.Sprintf("%d-W%02d", year, week)
			pm.WeeklyActivity = append(pm.WeeklyActivity, model.WeekActivity{
				Week:  key,
				Count: weekCounts[key],
			})
		}
	}

	return pm
}

// safePct returns the percentage of part/whole, or 0 if whole is 0.
func safePct(part, whole int) float64 {
	if whole == 0 {
		return 0
	}
	return float64(part) / float64(whole) * 100
}

// LoadReportDiscardReasons parses predicted discard reasons from a report file.
func LoadReportDiscardReasons(careerOpsPath, reportPath string) []string {
	if reportPath == "" {
		return nil
	}
	p := reportPath
	if strings.Contains(p, "](") {
		idx := strings.Index(p, "](")
		p = p[idx+2:]
		p = strings.TrimSuffix(p, ")")
	}
	fullPath := filepath.Join(careerOpsPath, p)
	content, err := os.ReadFile(fullPath)
	if err != nil {
		return nil
	}
	text := string(content)

	// Read the YAML list line by line: it ends at the first line that is not
	// an item, so the closing "---" of the front matter is never a reason.
	var reasons []string
	inList := false
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimRight(line, "\r")
		if !inList {
			inList = reDiscardKey.MatchString(line)
			continue
		}
		m := reDiscardItem.FindStringSubmatch(line)
		if m == nil {
			if strings.TrimSpace(line) == "" {
				continue
			}
			break
		}
		if reason := SanitizeTerminalText(yamlScalar(m[1])); reason != "" {
			reasons = append(reasons, reason)
		}
	}
	return reasons
}

// yamlScalar returns a one-line YAML scalar without its surrounding quotes.
// yamlSlashEscapes rewrites YAML escape pairs for strconv, left to right, so a
// doubled backslash stays doubled and only an unescaped backslash-slash becomes a
// slash (strconv does not know that YAML-only escape).
func yamlSlashEscapes(v string) string {
	if !strings.Contains(v, `\/`) {
		return v
	}
	var b strings.Builder
	b.Grow(len(v))
	for i := 0; i < len(v); {
		if v[i] == '\\' && i+1 < len(v) {
			if v[i+1] == '/' {
				b.WriteByte('/')
				i += 2
				continue
			}
			if v[i+1] == '\\' {
				b.WriteByte('\\')
				b.WriteByte('\\')
				i += 2
				continue
			}
		}
		b.WriteByte(v[i])
		i++
	}
	return b.String()
}

func yamlScalar(raw string) string {
	v := strings.TrimSpace(raw)
	if len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
		// YAML double quotes take escapes strconv does not (a backslash-slash for a
		// slash), so decode those first, keeping an escaped backslash intact.
		if u, err := strconv.Unquote(yamlSlashEscapes(v)); err == nil {
			return strings.TrimSpace(u)
		}
		return strings.TrimSpace(v[1 : len(v)-1])
	}
	if len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'' {
		return strings.TrimSpace(strings.ReplaceAll(v[1:len(v)-1], "''", "'"))
	}
	return v
}

// SaveAnonymousStat records an anonymized win stat to data/reported-hires.tsv.
func SaveAnonymousStat(careerOpsPath string, role string, weeks int) error {
	dirPath := filepath.Join(careerOpsPath, "data")
	if err := os.MkdirAll(dirPath, 0755); err != nil {
		return err
	}
	filePath := filepath.Join(dirPath, "reported-hires.tsv")
	f, err := os.OpenFile(filePath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	defer f.Close()

	fi, err := f.Stat()
	if err == nil && fi.Size() == 0 {
		_, _ = f.WriteString("Date\tRoleType\tWeeksToHire\n")
	}

	dateStr := time.Now().Format("2006-01-02")
	_, err = f.WriteString(fmt.Sprintf("%s\t%s\t%d\n", dateStr, role, weeks))
	return err
}
