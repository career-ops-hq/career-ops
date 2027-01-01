package data

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestUpdateApplicationStatusWaitsForSharedLock(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER_LOCK", "")
	tempDir, trackerPath := writeTracker(t, insertedColumnTracker)
	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 application, got %d", len(apps))
	}

	lock := holdNodeTrackerLock(t, trackerPath)
	done := make(chan error, 1)
	go func() {
		done <- UpdateApplicationStatus(tempDir, apps[0], "Interview")
	}()

	select {
	case err := <-done:
		lock.release()
		t.Fatalf("dashboard update bypassed shared lock: %v", err)
	case <-time.After(150 * time.Millisecond):
		// Expected: the update is blocked before its tracker read.
	}
	concurrentRow := "| 99 | 2026-06-02 | Concurrent Co | Engineer | Remote | 4.0/5 | Evaluated | ❌ | [99](reports/099.md) | concurrent update |"
	contentWhileLocked, err := os.ReadFile(trackerPath)
	if err != nil {
		lock.release()
		t.Fatalf("read tracker while holding lock: %v", err)
	}
	updatedWhileLocked := strings.TrimRight(string(contentWhileLocked), "\n") + "\n" + concurrentRow + "\n"
	if err := os.WriteFile(trackerPath, []byte(updatedWhileLocked), 0o644); err != nil {
		lock.release()
		t.Fatalf("simulate concurrent tracker update: %v", err)
	}
	// CHECKED, not discarded: a release that failed leaves the lock in place,
	// and the waiter below would then time out with a message that blames the
	// resume instead of the release.
	if err := lock.release(); err != nil {
		t.Fatalf("release first lock: %v", err)
	}

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("update after lock release: %v", err)
		}
	case <-time.After(10 * time.Second):
		// 10s against a 75ms production retry interval is a 133x margin, so
		// exhausting it means the waiter never re-acquired — i.e. the lock is
		// still there. Say whether it is, because that is the difference between
		// "slow" and "stuck" and the log could not tell them apart.
		t.Fatalf("dashboard update did not resume after lock release; %s", describeTrackerLock(lock.dir))
	}

	content, err := os.ReadFile(trackerPath)
	if err != nil {
		t.Fatalf("read tracker: %v", err)
	}
	if !strings.Contains(string(content), "| Interview |") {
		t.Fatalf("status was not updated after lock release:\n%s", content)
	}
	if !strings.Contains(string(content), concurrentRow) {
		t.Fatalf("dashboard update overwrote a row committed by the previous lock owner:\n%s", content)
	}
}

// Regression for #1180: a status word appearing as a substring of an earlier
// cell (Company "Applied Materials" contains "Applied") must not be rewritten;
// only the Status column changes.
func TestUpdateApplicationStatusOnlyRewritesStatusColumn(t *testing.T) {
	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("failed to create data dir: %v", err)
	}

	applications := `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 7 | 2026-06-23 | Applied Materials | Staff Android Engineer | 4.2/5 | Applied | ✅ | [7](reports/007.md) | substring trap |
`
	path := filepath.Join(dataDir, "applications.md")
	if err := os.WriteFile(path, []byte(applications), 0o644); err != nil {
		t.Fatalf("failed to write tracker: %v", err)
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 parsed application, got %d", len(apps))
	}

	if err := UpdateApplicationStatus(tempDir, apps[0], "Interview"); err != nil {
		t.Fatalf("UpdateApplicationStatus: %v", err)
	}

	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	out := string(got)

	if !strings.Contains(out, "| Applied Materials |") {
		t.Errorf("Company cell was corrupted, file now:\n%s", out)
	}
	if !strings.Contains(out, "| Interview |") {
		t.Errorf("Status cell was not updated to Interview, file now:\n%s", out)
	}
	if strings.Contains(out, "Interview Materials") {
		t.Errorf("status word was replaced inside the Company cell, file now:\n%s", out)
	}

	reparsed := mustParseApplications(t, tempDir)
	if reparsed[0].Company != "Applied Materials" {
		t.Errorf("company = %q, want \"Applied Materials\"", reparsed[0].Company)
	}
	if reparsed[0].Status != "Interview" {
		t.Errorf("status = %q, want \"Interview\"", reparsed[0].Status)
	}
}

func TestParseApplicationsUsesTrackerNumberColumn(t *testing.T) {
	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("failed to create data dir: %v", err)
	}

	applications := `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 140 | 2026-04-16 | Arize AI | AI Engineer, Instrumentation | 4.7/5 | Evaluated | ✅ | [140](reports/140-arize-ai-engineer-instrumentation-2026-04-16.md) | Strong fit |
| 143 | 2026-04-16 | Arize AI | AI Sales Engineer, US | 4.1/5 | Evaluated | ❌ | [143](reports/143-arize-ai-sales-engineer-us-2026-04-16.md) | Good fit |
`

	applicationsPath := filepath.Join(dataDir, "applications.md")
	if err := os.WriteFile(applicationsPath, []byte(applications), 0o644); err != nil {
		t.Fatalf("failed to write applications tracker: %v", err)
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 2 {
		t.Fatalf("expected 2 parsed applications, got %d", len(apps))
	}

	if apps[0].Number != 140 {
		t.Fatalf("expected first application number to be 140, got %d", apps[0].Number)
	}
	if apps[1].Number != 143 {
		t.Fatalf("expected second application number to be 143, got %d", apps[1].Number)
	}
	if apps[0].ReportNumber != "140" || apps[1].ReportNumber != "143" {
		t.Fatalf("expected report numbers to stay aligned with tracker IDs, got %q and %q", apps[0].ReportNumber, apps[1].ReportNumber)
	}
}

func TestParseApplicationsResolvesTrackerRelativeReportLinks(t *testing.T) {
	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	reportsDir := filepath.Join(tempDir, "reports")
	for _, dir := range []string{dataDir, reportsDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("failed to create dir %s: %v", dir, err)
		}
	}

	// Tracker links are written relative to the tracker file itself
	// (merge-tracker.mjs normalization): ../reports/... when the tracker
	// lives under data/. Legacy trackers may still carry root-relative
	// links; both must resolve to the same on-disk report.
	applications := `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-06-03 | Acme | Engineer | 4.0/5 | Evaluated | ✅ | [1](../reports/001-acme-2026-06-03.md) | Tracker-relative link |
| 2 | 2026-06-03 | Legacy Co | Engineer | 3.0/5 | Evaluated | ❌ | [2](reports/002-legacy-2026-06-03.md) | Legacy root-relative link |
`

	if err := os.WriteFile(filepath.Join(dataDir, "applications.md"), []byte(applications), 0o644); err != nil {
		t.Fatalf("failed to write applications tracker: %v", err)
	}
	for _, name := range []string{"001-acme-2026-06-03.md", "002-legacy-2026-06-03.md"} {
		if err := os.WriteFile(filepath.Join(reportsDir, name), []byte("# Report\n"), 0o644); err != nil {
			t.Fatalf("failed to write report %s: %v", name, err)
		}
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 2 {
		t.Fatalf("expected 2 parsed applications, got %d", len(apps))
	}

	wantFirst := filepath.Join("reports", "001-acme-2026-06-03.md")
	if apps[0].ReportPath != wantFirst {
		t.Fatalf("expected tracker-relative link to resolve to %q, got %q", wantFirst, apps[0].ReportPath)
	}
	wantSecond := filepath.Join("reports", "002-legacy-2026-06-03.md")
	if apps[1].ReportPath != wantSecond {
		t.Fatalf("expected legacy root-relative link to resolve to %q, got %q", wantSecond, apps[1].ReportPath)
	}

	// Every consumer joins ReportPath against careerOpsPath — both rows
	// must point at files that exist.
	for i, app := range apps {
		if _, err := os.Stat(filepath.Join(tempDir, app.ReportPath)); err != nil {
			t.Fatalf("row %d: resolved report path %q does not exist: %v", i, app.ReportPath, err)
		}
	}
}

func TestNormalizeStatusSpeculative(t *testing.T) {
	cases := map[string]string{
		"Speculative": "speculative",
		"speculative": "speculative",
		"gambit":      "speculative",
		"spec":        "speculative",
	}
	for in, want := range cases {
		if got := NormalizeStatus(in); got != want {
			t.Fatalf("NormalizeStatus(%q) = %q, want %q", in, got, want)
		}
	}
}

// A report named with parentheses must resolve whole: a `[^)]+` link regex
// cut `001-acme-(berlin)-….md` at the first `)` (career-ops-hq/career-ops#5482).
func TestParseApplicationsKeepsParenthesesInReportLink(t *testing.T) {
	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	reportsDir := filepath.Join(tempDir, "reports")
	for _, dir := range []string{dataDir, reportsDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("failed to create dir %s: %v", dir, err)
		}
	}
	const report = "001-acme-(berlin)-2026-10-01.md"
	applications := `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-10-01 | Acme (Berlin) | Engineer | 4.2/5 | Evaluated | ❌ | [1](../reports/` + report + `) | note |
`
	if err := os.WriteFile(filepath.Join(dataDir, "applications.md"), []byte(applications), 0o644); err != nil {
		t.Fatalf("failed to write applications tracker: %v", err)
	}
	if err := os.WriteFile(filepath.Join(reportsDir, report), []byte("# Report\n"), 0o644); err != nil {
		t.Fatalf("failed to write report: %v", err)
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 parsed application, got %d", len(apps))
	}
	if apps[0].ReportNumber != "1" {
		t.Fatalf("expected report number 1, got %q", apps[0].ReportNumber)
	}
	if want := filepath.Join("reports", report); apps[0].ReportPath != want {
		t.Fatalf("expected report path %q, got %q", want, apps[0].ReportPath)
	}
}

// A report link is a tracker cell, not a trusted path: `..` must not let it
// resolve to a file outside the data root. Every consumer joins ReportPath
// against careerOpsPath and reads it, and the same package already rejects
// crafted tracker rows on the PDF path (isSafeRepoRelativePath, pdf.go).
func TestParseApplicationsRejectsReportPathEscape(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "root")
	dataDir := filepath.Join(root, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("failed to create data dir: %v", err)
	}
	// The file the escaping link would reach.
	secret := filepath.Join(base, "secret.md")
	if err := os.WriteFile(secret, []byte("# Not a report\n"), 0o644); err != nil {
		t.Fatalf("failed to write file outside the data root: %v", err)
	}
	applications := `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-11-15 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | [1](../../secret.md) | escaping link |
`
	if err := os.WriteFile(filepath.Join(dataDir, "applications.md"), []byte(applications), 0o644); err != nil {
		t.Fatalf("failed to write applications tracker: %v", err)
	}

	apps := mustParseApplications(t, root)
	if len(apps) != 1 {
		t.Fatalf("expected 1 parsed application, got %d", len(apps))
	}
	if got := apps[0].ReportPath; got != "" {
		t.Fatalf("a report link that escapes the data root must not resolve, got %q", got)
	}
}

// writeTracker writes applications.md under data/ and returns the temp root and
// the tracker path.
func writeTracker(t *testing.T, body string) (string, string) {
	t.Helper()
	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	path := filepath.Join(dataDir, "applications.md")
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatalf("write tracker: %v", err)
	}
	return tempDir, path
}

const insertedColumnTracker = `# Applications Tracker

| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |
|---|------|---------|------|----------|-------|--------|-----|--------|-------|
| 1 | 2026-06-01 | Acme | VP Marketing | Remote | 4.5/5 | Applied | ✅ | [1](reports/001.md) | hot lead |
`

// A tracker with a Location column inserted before Score (the customized layout
// the Node tracker tooling supports since #954) must not desync the Go reader.
// Without header-aware mapping, Status reads the Score cell and the report link
// reads the PDF cell, so ReportNumber comes back empty.
func TestParseApplicationsMapsColumnsByHeader(t *testing.T) {
	tempDir, _ := writeTracker(t, insertedColumnTracker)

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 application, got %d", len(apps))
	}
	a := apps[0]
	if a.Company != "Acme" {
		t.Errorf("Company = %q, want \"Acme\"", a.Company)
	}
	if a.Role != "VP Marketing" {
		t.Errorf("Role = %q, want \"VP Marketing\"", a.Role)
	}
	if a.Status != "Applied" {
		t.Errorf("Status = %q, want \"Applied\"", a.Status)
	}
	if a.ScoreRaw != "4.5/5" {
		t.Errorf("ScoreRaw = %q, want \"4.5/5\"", a.ScoreRaw)
	}
	if !a.HasPDF {
		t.Errorf("HasPDF = false, want true")
	}
	if a.ReportNumber != "1" {
		t.Errorf("ReportNumber = %q, want \"1\"", a.ReportNumber)
	}
}

// An explicit tracker Location column is shown as-is, even for a town no
// built-in city list knows and with nothing location-like in Notes.
func TestParseApplicationsReadsLocationColumn(t *testing.T) {
	tempDir, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |
|---|------|---------|------|----------|-------|--------|-----|--------|-------|
| 1 | 2026-06-01 | Acme | Engineer | Cardiff, UK | 4.0/5 | Applied | | | |
`)

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 application, got %d", len(apps))
	}
	if apps[0].Location != "Cardiff, UK" {
		t.Errorf("Location = %q, want \"Cardiff, UK\"", apps[0].Location)
	}
}

func TestParseApplicationsUsesTrackerURLBeforeLegacyEnrichment(t *testing.T) {
	tempDir, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|------|---------|------|-------|--------|-----|--------|-------|-----|
| 1 | 2026-08-28 | Acme | Triage Engineer | 4.0/5 | Evaluated | — | — | triage only | https://jobs.example.com/triage |
| 2 | 2026-08-28 | Globex | Platform Engineer | 4.2/5 | Evaluated | — | [2](../reports/002-globex.md) | has report | https://jobs.example.com/tracker |
| 3 | 2026-08-28 | Initech | Legacy Engineer | 3.9/5 | Evaluated | — | [3](../reports/003-initech.md) | legacy fallback | |
`)

	reportsDir := filepath.Join(tempDir, "reports")
	if err := os.MkdirAll(reportsDir, 0o755); err != nil {
		t.Fatalf("mkdir reports: %v", err)
	}
	if err := os.WriteFile(
		filepath.Join(reportsDir, "002-globex.md"),
		[]byte("**URL:** https://jobs.example.com/report\n"),
		0o644,
	); err != nil {
		t.Fatalf("write report: %v", err)
	}
	if err := os.WriteFile(
		filepath.Join(reportsDir, "003-initech.md"),
		[]byte("**URL:** https://jobs.example.com/legacy\n"),
		0o644,
	); err != nil {
		t.Fatalf("write legacy report: %v", err)
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 3 {
		t.Fatalf("expected 3 applications, got %d", len(apps))
	}
	if got := apps[0].JobURL; got != "https://jobs.example.com/triage" {
		t.Errorf("triage-only JobURL = %q, want tracker URL", got)
	}
	if got := apps[1].JobURL; got != "https://jobs.example.com/tracker" {
		t.Errorf("report-backed JobURL = %q, want tracker URL to take precedence", got)
	}
	if got := apps[2].JobURL; got != "https://jobs.example.com/legacy" {
		t.Errorf("legacy JobURL = %q, want report URL fallback", got)
	}
}

// The width a row must have comes from the header, as parseTrackerRow in
// tracker-parse.mjs derives it, not from a fixed 8. Fixed, it dropped every row
// of a narrower tracker without an error, and read a row that is missing an
// interior cell with every later column shifted one to the left.
func TestParseApplicationsRowWidthFollowsTheHeader(t *testing.T) {
	narrow, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Score | Status | Report |
|---|---|---|---|---|---|---|
| 1 | 2026-08-28 | Acme | Platform Engineer | 4.0/5 | Applied | — |
| 2 | 2026-08-29 | Globex | Data Engineer | 4.2/5 | Evaluated | — |
`)
	apps := mustParseApplications(t, narrow)
	if len(apps) != 2 {
		t.Fatalf("7-column tracker parsed %d rows, want 2", len(apps))
	}
	if apps[0].Status != "Applied" || apps[1].Company != "Globex" {
		t.Errorf("7-column tracker read as %q/%q, want Applied/Globex", apps[0].Status, apps[1].Company)
	}

	// The second row lost its Score cell: read anyway, its status would be ❌.
	wide, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-08-28 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | — | ok | https://jobs.example.com/1 |
| 2 | 2026-08-29 | Globex | Data Engineer | Evaluated | ❌ | — | missing score | https://jobs.example.com/2 |
`)
	apps = mustParseApplications(t, wide)
	if len(apps) != 1 || apps[0].Company != "Acme" {
		t.Fatalf("a row missing an interior cell must be skipped, got %d rows: %+v", len(apps), apps)
	}

	// The second row's Notes cell is empty and flush against the closing pipe.
	// That row is complete, and Node reads it: a guard counting a cell short
	// would lose it.
	flush, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | 2026-08-28 | Acme | Platform Engineer | 4.0/5 | Applied | ❌ | — | ok |
| 2 | 2026-08-29 | Globex | Data Engineer | 4.2/5 | Evaluated | ❌ | — ||
`)
	apps = mustParseApplications(t, flush)
	if len(apps) != 2 || apps[1].Company != "Globex" || apps[1].Status != "Evaluated" {
		t.Fatalf("a row with an empty last cell must be kept, got %d rows: %+v", len(apps), apps)
	}
}

// A URL cell that names no posting is not a JobURL: the "—" empty-cell marker
// a hand-added row carries, "N/A", or a local:jds/ pointer. Kept as one, it
// switched off every enrichment tier, since each runs only for an empty
// JobURL, so the report's own **URL:** header was never read. And the
// pipeline's open action handed "—" to the platform opener.
func TestParseApplicationsTreatsPlaceholderURLCellsAsAbsent(t *testing.T) {
	tempDir, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|------|---------|------|-------|--------|-----|--------|-------|-----|
| 1 | 2026-08-28 | Acme | Platform Engineer | 4.0/5 | Evaluated | — | [1](../reports/001-acme.md) | dash cell | — |
| 2 | 2026-08-28 | Globex | Data Engineer | 4.2/5 | Evaluated | — | [2](../reports/002-globex.md) | n/a cell | N/A |
| 3 | 2026-08-28 | Initech | Analyst | 3.9/5 | Evaluated | — | — | local pointer | local:jds/initech-analyst.md |
`)

	reportsDir := filepath.Join(tempDir, "reports")
	if err := os.MkdirAll(reportsDir, 0o755); err != nil {
		t.Fatalf("mkdir reports: %v", err)
	}
	for name, url := range map[string]string{
		"001-acme.md":   "https://jobs.example.com/acme",
		"002-globex.md": "https://jobs.example.com/globex",
	} {
		if err := os.WriteFile(filepath.Join(reportsDir, name), []byte("**URL:** "+url+"\n"), 0o644); err != nil {
			t.Fatalf("write report %s: %v", name, err)
		}
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 3 {
		t.Fatalf("expected 3 applications, got %d", len(apps))
	}
	for i, want := range []string{"https://jobs.example.com/acme", "https://jobs.example.com/globex", ""} {
		if got := apps[i].JobURL; got != want {
			t.Errorf("row %d (%s) JobURL = %q, want %q", i+1, apps[i].Company, got, want)
		}
	}
}

// End-to-end status update on the inserted-column layout: parse, update, and
// re-parse. Only the Status cell may change; every other cell stays intact.
func TestUpdateApplicationStatusInsertedColumn(t *testing.T) {
	tempDir, path := writeTracker(t, insertedColumnTracker)

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 application, got %d", len(apps))
	}
	if err := UpdateApplicationStatus(tempDir, apps[0], "Interview"); err != nil {
		t.Fatalf("UpdateApplicationStatus: %v", err)
	}

	out, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	got := string(out)
	if !strings.Contains(got, "| Interview |") {
		t.Errorf("Status cell not updated to Interview, file now:\n%s", got)
	}
	if strings.Count(got, "Interview") != 1 {
		t.Errorf("write touched an unintended cell; %d occurrences of Interview:\n%s", strings.Count(got, "Interview"), got)
	}
	for _, cell := range []string{"| Acme |", "| VP Marketing |", "| Remote |", "| 4.5/5 |", "| ✅ |"} {
		if !strings.Contains(got, cell) {
			t.Errorf("expected intact cell %q missing after write:\n%s", cell, got)
		}
	}

	reparsed := mustParseApplications(t, tempDir)
	if reparsed[0].Status != "Interview" {
		t.Errorf("reparsed Status = %q, want \"Interview\"", reparsed[0].Status)
	}
	if reparsed[0].ScoreRaw != "4.5/5" {
		t.Errorf("reparsed ScoreRaw = %q, want \"4.5/5\"", reparsed[0].ScoreRaw)
	}
}

// resolveTrackerColumns detects the header layout, and falls back to the legacy
// fixed layout when no recognizable header row is present.
func TestResolveTrackerColumns(t *testing.T) {
	header := strings.Split(insertedColumnTracker, "\n")
	cols := resolveTrackerColumns(header)
	if cols["status"] != 6 {
		t.Errorf("status index = %d, want 6 (inserted Location column)", cols["status"])
	}
	if cols["score"] != 5 {
		t.Errorf("score index = %d, want 5", cols["score"])
	}

	headerless := []string{"| 1 | 2026-06-01 | Acme | VP Marketing | 4.5/5 | Applied | ✅ | [1](reports/001.md) | note |"}
	fallback := resolveTrackerColumns(headerless)
	if fallback["status"] != 5 {
		t.Errorf("fallback status index = %d, want 5 (legacy layout)", fallback["status"])
	}
}

func TestParseApplicationsRespectsCareerOpsTracker(t *testing.T) {
	tempDir := t.TempDir()

	// Create a tracker file outside the tempDir's default search paths
	customTrackerPath := filepath.Join(tempDir, "custom-tracker.md")

	applications := `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-07-01 | CustomCo | Specialist | 3.5/5 | Applied | ❌ | - | - |
`
	if err := os.WriteFile(customTrackerPath, []byte(applications), 0o644); err != nil {
		t.Fatalf("failed to write custom tracker: %v", err)
	}

	t.Setenv("CAREER_OPS_TRACKER", customTrackerPath)

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 parsed application, got %d", len(apps))
	}

	if apps[0].Company != "CustomCo" {
		t.Errorf("expected company CustomCo, got %q", apps[0].Company)
	}
}

// A duplicated header name resolves to its LAST occurrence, matching
// detectColumns in tracker-parse.mjs — the JS and Go readers must map an
// identical header row identically.
func TestResolveTrackerColumnsDuplicateHeaderLastWins(t *testing.T) {
	dup := strings.Split(`| # | Notes | Company | Role | Score | Status | PDF | Report | Notes |
|---|-------|---------|------|-------|--------|-----|--------|-------|
| 1 | stray | Acme | Engineer | 4.0/5 | Applied | ✅ | — | real note |`, "\n")
	cols := resolveTrackerColumns(dup)
	// Verify that the last "Notes" column wins
	if cols["notes"] != 8 {
		t.Fatalf("notes index = %d, expected 8 (tracker-parse.mjs parity)", cols["notes"])
	}
}

// A Via column (intermediary channel, #1596) between Company and Role maps by
// header name; later columns keep their correct indices.
func TestResolveTrackerColumnsVia(t *testing.T) {
	viaTracker := strings.Split(`| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 1 | 2026-01-05 | ? | Hays | Data Engineer | 4.2/5 | Applied | ✅ | — | fintech, Leeds |`, "\n")
	cols := resolveTrackerColumns(viaTracker)
	if cols["via"] != 3 {
		t.Errorf("via index = %d, want 3", cols["via"])
	}
	if cols["role"] != 4 {
		t.Errorf("role index = %d, want 4 (shifted by Via column)", cols["role"])
	}
	if cols["status"] != 6 {
		t.Errorf("status index = %d, want 6", cols["status"])
	}
}

// TestNormalizeStatus verifies that localized string variants map to the canonical English form.
func TestNormalizeStatus(t *testing.T) {
	tests := []struct {
		input string
		want  string
	}{
		// Turkish status strings
		{"değerlendirildi", "evaluated"},
		{"Değerlendirildi", "evaluated"},
		{"DEĞERLENDİRİLDİ", "evaluated"},
		{"başvuruldu", "applied"},
		{"Başvuruldu", "applied"},
		{"BAŞVURULDU", "applied"},
		{"yanıt verildi", "responded"},
		{"yanıt_verildi", "responded"},
		{"YANIT VERİLDİ", "responded"},
		{"mülakat", "interview"},
		{"Mülakat", "interview"},
		{"MÜLAKAT", "interview"},
		{"teklif", "offer"},
		{"Teklif", "offer"},
		{"TEKLİF", "offer"},
		{"reddedildi", "rejected"},
		{"Reddedildi", "rejected"},
		{"REDDEDİLDİ", "rejected"},
		{"iptal edildi", "discarded"},
		{"iptal_edildi", "discarded"},
		{"İPTAL EDİLDİ", "discarded"},
		{"uygun değil", "skip"},
		{"uygun_değil", "skip"},
		{"UYGUN DEĞİL", "skip"},

		// No-diacritic variants
		{"degerlendirildi", "evaluated"},
		{"DEGERLENDIRILDI", "evaluated"},
		{"basvuruldu", "applied"},
		{"BASVURULDU", "applied"},
		{"yanit verildi", "responded"},
		{"mulakat", "interview"},
		{"uygun degil", "skip"},

		// English status strings
		{"Evaluated", "evaluated"},
		{"Applied", "applied"},
		{"Responded", "responded"},
		{"Assessment", "assessment"},
		{"online screening", "assessment"},
		{"screening", "assessment"},
		{"online assessment", "assessment"},
		{"online_assessment", "assessment"},
		{"phone screening", "phone screening"},
		{"Interview - phone screening", "interview"},
		{"Assessment prep", "assessment prep"},
		{"Interview", "interview"},
		{"Offer", "offer"},
		{"Rejected", "rejected"},
		{"Discarded", "discarded"},
		{"SKIP", "skip"},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.input, func(t *testing.T) {
			t.Parallel()
			if got := NormalizeStatus(tt.input); got != tt.want {
				t.Errorf("NormalizeStatus(%q) = %q; want %q", tt.input, got, tt.want)
			}
		})
	}
}

func TestStatusPrioritySpeculativeBeatsTerminal(t *testing.T) {
	if StatusPriority("Speculative") >= StatusPriority("skip") {
		t.Fatalf("Speculative should sort ahead of skip/rejected/discarded")
	}
}

// When an external writer (set-status.mjs, merge-tracker.mjs, another session)
// changes a row's status while the dashboard is open, the in-memory "old"
// status no longer matches the file. That write is now refused: the picker's
// consent belongs to the application it displayed, not to a row number another
// session has moved on. The original regression this test guarded — the update
// silently no-opping instead of landing in the Status column, which is
// identified via the header — is still checked, after a reload.
func TestUpdateApplicationStatusWithStaleInMemoryStatus(t *testing.T) {
	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	applications := `# Applications Tracker

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 28 | 2026-07-10 | ? | DaCodes | Backend Engineer | 3.1/5 | Evaluated | ✅ | [28](../reports/028-dacodes.md) | note |
`
	path := filepath.Join(dataDir, "applications.md")
	if err := os.WriteFile(path, []byte(applications), 0o644); err != nil {
		t.Fatalf("write tracker: %v", err)
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 app, got %d", len(apps))
	}

	// Simulate an external writer changing the status on disk after parse.
	external := strings.Replace(applications, "| Evaluated |", "| Applied |", 1)
	if err := os.WriteFile(path, []byte(external), 0o644); err != nil {
		t.Fatalf("rewrite tracker: %v", err)
	}

	// apps[0].Status is still "Evaluated" (stale) — refused, and the file is
	// left exactly as the external writer left it.
	stale := UpdateApplicationStatus(tempDir, apps[0], "Interview")
	if stale == nil || !strings.Contains(stale.Error(), "reloaded, pick the status again") {
		t.Fatalf("a stale displayed status must be refused, got %v", stale)
	}
	if out, err := os.ReadFile(path); err != nil || string(out) != external {
		t.Fatalf("refused write changed the tracker: %v, %s", err, out)
	}

	// Reload and retry: the update lands in the Status column, never a no-op.
	reloaded := mustParseApplications(t, tempDir)
	if err := UpdateApplicationStatus(tempDir, reloaded[0], "Interview"); err != nil {
		t.Fatalf("UpdateApplicationStatus after a reload: %v", err)
	}

	out, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	if !strings.Contains(string(out), "| Interview |") {
		t.Errorf("status not updated, file now:\n%s", string(out))
	}
	if strings.Contains(string(out), "| Applied |") || strings.Contains(string(out), "| Evaluated |") {
		t.Errorf("old status still present, file now:\n%s", string(out))
	}
}

// A row whose canonical status column holds something unrecognizable must NOT
// be guessed at — the update fails loudly instead of corrupting a cell.
func TestUpdateApplicationStatusRefusesUnrecognizableCell(t *testing.T) {
	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	applications := `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 3 | 2026-07-10 | Acme | Engineer | 3.1/5 | Evaluated | ✅ | [3](reports/003.md) | note |
`
	path := filepath.Join(dataDir, "applications.md")
	if err := os.WriteFile(path, []byte(applications), 0o644); err != nil {
		t.Fatalf("write tracker: %v", err)
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 app, got %d", len(apps))
	}

	// Corrupt the status cell into something that is not a status.
	broken := strings.Replace(applications, "| Evaluated |", "| ??? |", 1)
	if err := os.WriteFile(path, []byte(broken), 0o644); err != nil {
		t.Fatalf("rewrite tracker: %v", err)
	}

	if err := UpdateApplicationStatus(tempDir, apps[0], "Interview"); err == nil {
		t.Fatal("expected an error when the status cell is unrecognizable, got nil")
	}

	out, _ := os.ReadFile(path)
	if !strings.Contains(string(out), "| ??? |") {
		t.Errorf("file was modified despite refusal, now:\n%s", string(out))
	}
}

// The URL cell is written as a markdown link with a short label (#3516), while
// trackers written before that — and any row no merge has rewritten since —
// still carry the bare URL. Tier 0 of the JobURL chain must read the same href
// out of both, because failing to read one does not error: it looks exactly
// like a row with no URL and falls through to the report / scan-history tiers,
// which resolve a different posting.
func TestExtractCellURLReadsBothWrittenForms(t *testing.T) {
	cases := []struct {
		name string
		cell string
		want string
	}{
		{"bare (pre-#3516 tracker)", "https://jobs.ashbyhq.com/temporal/8a65908d", "https://jobs.ashbyhq.com/temporal/8a65908d"},
		{"linked with an ATS label", "[ashby](https://jobs.ashbyhq.com/temporal/8a65908d)", "https://jobs.ashbyhq.com/temporal/8a65908d"},
		{"linked with a host label", "[careers.snowflake.com](https://careers.snowflake.com/us/en/job/4735b223/Director)", "https://careers.snowflake.com/us/en/job/4735b223/Director"},
		{"href with balanced parens is not truncated", "[example.com](https://example.com/jobs/eng(remote))", "https://example.com/jobs/eng(remote)"},
		{"angle-bracketed destination", "[example.com](<https://example.com/jobs/1>)", "https://example.com/jobs/1"},
		{"query string survives", "[greenhouse](https://boards.greenhouse.io/acme/jobs/9?gh_jid=123)", "https://boards.greenhouse.io/acme/jobs/9?gh_jid=123"},
		{"empty cell", "", ""},
		{"placeholder is passed through, not invented into a URL", "—", "—"},
		{"non-http link is not mistaken for a posting URL", "[jd](local:jds/acme.md)", "[jd](local:jds/acme.md)"},
	}
	for _, tc := range cases {
		if got := extractCellURL(tc.cell); got != tc.want {
			t.Errorf("%s: extractCellURL(%q) = %q, want %q", tc.name, tc.cell, got, tc.want)
		}
	}
}

// The same property end to end: a linked cell and a bare cell must produce the
// same JobURL, and the linked one must still beat the report-header tier.
func TestParseApplicationsReadsLinkedURLCells(t *testing.T) {
	tempDir, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|------|---------|------|-------|--------|-----|--------|-------|-----|
| 1 | 2026-08-28 | Acme | Triage Engineer | 4.0/5 | Evaluated | — | — | linked | [jobs.example.com](https://jobs.example.com/triage) |
| 2 | 2026-08-28 | Globex | Platform Engineer | 4.2/5 | Evaluated | — | [2](../reports/002-globex.md) | linked, has report | [jobs.example.com](https://jobs.example.com/tracker) |
`)

	reportsDir := filepath.Join(tempDir, "reports")
	if err := os.MkdirAll(reportsDir, 0o755); err != nil {
		t.Fatalf("mkdir reports: %v", err)
	}
	if err := os.WriteFile(
		filepath.Join(reportsDir, "002-globex.md"),
		[]byte("**URL:** https://jobs.example.com/report\n"),
		0o644,
	); err != nil {
		t.Fatalf("write report: %v", err)
	}

	apps := mustParseApplications(t, tempDir)
	if len(apps) != 2 {
		t.Fatalf("expected 2 applications, got %d", len(apps))
	}
	if got := apps[0].JobURL; got != "https://jobs.example.com/triage" {
		t.Errorf("linked JobURL = %q, want the href", got)
	}
	if got := apps[1].JobURL; got != "https://jobs.example.com/tracker" {
		t.Errorf("linked JobURL = %q, want the tracker href to beat the report header", got)
	}
}

// The writer only links a href that survives a markdown destination byte for
// byte (merge-tracker.mjs isLinkableDestination); everything else is written
// bare. Both forms must read back whole HERE too — the Node parser and this
// regex disagreeing about a row's URL is the drift the shared extractor exists
// to prevent. TestExtractCellURLMatchesNodeReader pins the full parity table.
func TestExtractCellURLAgreesWithTheWriterOnUnlinkableHrefs(t *testing.T) {
	cases := []struct {
		name string
		cell string
		want string
	}{
		// Written bare by the writer, so they must read back verbatim.
		{"unmatched close paren, bare", "https://example.com/jobs/a)b", "https://example.com/jobs/a)b"},
		{"unmatched open paren, bare", "https://example.com/jobs/a(b", "https://example.com/jobs/a(b"},
		{"backslash, bare", `https://example.com/jobs/a\b`, `https://example.com/jobs/a\b`},
		// Written linked, because balanced parens round-trip.
		{"balanced parens, linked", "[example.com](https://example.com/jobs/eng(remote))", "https://example.com/jobs/eng(remote)"},
		// Whitespace is percent-encoded by the writer rather than left raw.
		{"encoded space, linked", "[example.com](https://example.com/jobs/a%20b)", "https://example.com/jobs/a%20b"},
	}
	for _, tc := range cases {
		if got := extractCellURL(tc.cell); got != tc.want {
			t.Errorf("%s: extractCellURL(%q) = %q, want %q", tc.name, tc.cell, got, tc.want)
		}
	}
}

// One table, two readers: test-fixtures/url-cell-parity.json is asserted here
// against extractCellURL and in tracker-columns-tests.mjs against Node's
// extractCellUrl. Its expectations were generated from the Node reader, so this
// test failing means the Go port has drifted from the parser merge-tracker keys
// on — and a hand-edited cell would show the dashboard one posting while dedup
// matched another. The table includes every cell the earlier regex-based reader
// got wrong (#3854 review). Same shape as tracker_aliases_test.go.
func TestExtractCellURLMatchesNodeReader(t *testing.T) {
	content, err := os.ReadFile(filepath.Join("..", "..", "..", "test-fixtures", "url-cell-parity.json"))
	if err != nil {
		t.Fatalf("read shared URL-cell parity fixture: %v", err)
	}
	var fixture struct {
		Cases []struct {
			Name string `json:"name"`
			Cell string `json:"cell"`
			Href string `json:"href"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(content, &fixture); err != nil {
		t.Fatalf("parse shared URL-cell parity fixture: %v", err)
	}
	if len(fixture.Cases) == 0 {
		t.Fatal("shared URL-cell parity fixture has no cases")
	}
	for _, tc := range fixture.Cases {
		if got := extractCellURL(tc.Cell); got != tc.Href {
			t.Errorf("%s: extractCellURL(%q) = %q, Node reader gives %q", tc.Name, tc.Cell, got, tc.Href)
		}
	}
}

// One table, two readers: test-fixtures/tracker-row-split-parity.json is
// asserted here against splitTrackerRow and in
// tests/tracker-row-split-parity.test.mjs against Node's splitTrackerCells. A
// tab only marks a legacy tab-delimited row when the line has at most two
// pipes; in a pipe table it is note text that set-status.mjs --note keeps
// verbatim. Splitting such a row on tabs left fewer than eight fields, so
// ParseApplications dropped it while Node and the web still showed it.
func TestSplitTrackerRowMatchesNodeReader(t *testing.T) {
	content, err := os.ReadFile(filepath.Join("..", "..", "..", "test-fixtures", "tracker-row-split-parity.json"))
	if err != nil {
		t.Fatalf("read shared row-split parity fixture: %v", err)
	}
	var fixture struct {
		Cases []struct {
			Name  string   `json:"name"`
			Line  string   `json:"line"`
			Cells []string `json:"cells"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(content, &fixture); err != nil {
		t.Fatalf("parse shared row-split parity fixture: %v", err)
	}
	if len(fixture.Cases) == 0 {
		t.Fatal("shared row-split parity fixture has no cases")
	}
	for _, tc := range fixture.Cases {
		if got := splitTrackerRow(tc.Line); !reflect.DeepEqual(got, tc.Cells) {
			t.Errorf("%s: splitTrackerRow(%q) = %q, Node reader gives %q", tc.Name, tc.Line, got, tc.Cells)
		}
	}
}

// A pipe row whose notes hold a tab must still reach the pipeline.
func TestParseApplicationsKeepsPipeRowWithTabInNotes(t *testing.T) {
	tempDir, _ := writeTracker(t, "# Applications Tracker\n\n"+
		"| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n"+
		"|---|------|---------|------|-------|--------|-----|--------|-------|\n"+
		"| 7 | 2026-09-01 | Example Co | Engineer | 4.2/5 | Applied | ✅ | — | recruiter said:\tcall Tue |\n")
	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 application, got %d", len(apps))
	}
	if apps[0].Company != "Example Co" || apps[0].Status != "Applied" {
		t.Errorf("row parsed as company %q status %q, want Example Co / Applied", apps[0].Company, apps[0].Status)
	}
}

// A legacy tab-delimited row with nothing in Notes ends in a tab. That tab is
// the delimiter before the empty cell, so the row is complete and must not be
// dropped, with LF and with CRLF line endings.
func TestParseApplicationsKeepsTabRowWithEmptyNotes(t *testing.T) {
	for name, eol := range map[string]string{"LF": "\n", "CRLF": "\r\n"} {
		t.Run(name, func(t *testing.T) {
			tempDir, _ := writeTracker(t, strings.Join([]string{
				"# Applications Tracker",
				"",
				"| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
				"|---|------|---------|------|-------|--------|-----|--------|-------|",
				"| 1\t2026-09-01\tExample Co\tEngineer\t4.2/5\tApplied\t❌\t—\tvia referral",
				"| 2\t2026-09-02\tSample Inc\tEngineer\t4.0/5\tInterview\t❌\t—\t",
				"",
			}, eol))
			apps := mustParseApplications(t, tempDir)
			if len(apps) != 2 {
				t.Fatalf("expected 2 applications, got %d", len(apps))
			}
			got := apps[1]
			if got.Number != 2 || got.Company != "Sample Inc" || got.Status != "Interview" || got.Notes != "" {
				t.Errorf("row 2 parsed as #%d %q %q notes %q, want #2 Sample Inc / Interview with empty notes",
					got.Number, got.Company, got.Status, got.Notes)
			}
		})
	}
}

func TestParseApplicationsKeepsNumberOfTabRowWithOddOpening(t *testing.T) {
	for name, open := range map[string]string{
		"tab after the opening pipe":        "|\t",
		"no-break space before the opening": "\u00a0| ",
	} {
		t.Run(name, func(t *testing.T) {
			tempDir, _ := writeTracker(t, strings.Join([]string{
				"| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
				"|---|------|---------|------|-------|--------|-----|--------|-------|",
				open + "7\t2026-09-01\tExample Co\tEngineer\t4.2/5\tApplied\t❌\t—\tvia referral",
				"",
			}, "\n"))
			apps := mustParseApplications(t, tempDir)
			if len(apps) != 1 {
				t.Fatalf("expected 1 application, got %d", len(apps))
			}
			got := apps[0]
			if got.Number != 7 || got.TrackerNumberMissing || got.Company != "Example Co" || got.Status != "Applied" {
				t.Errorf("row parsed as #%d (missing %v) %q %q, want #7 Example Co / Applied",
					got.Number, got.TrackerNumberMissing, got.Company, got.Status)
			}
		})
	}
}

// The number of a row that opens with a pipe and a tab is one tracker-parse.mjs
// does not read, so such a row is read as it always was: at its place under any
// column order, and not at all when it is a cell short. A tab at the end
// does not make up for a missing cell in a row with a second pipe either.
func TestParseApplicationsReadsTabRowThatOpensWithATabAsBefore(t *testing.T) {
	tempDir, _ := writeTracker(t, strings.Join([]string{
		"| Company | # | Role | Score | Status |",
		"|---------|---|------|-------|--------|",
		"|\tExample Co\t7\tEngineer\t4/5\tApplied",
		"|\u00a0\tOther Ltd\t9\tEngineer\t4/5\tApplied",
		"|\tSample Inc\t8\tEngineer\t4/5\t",
		"| Closed Corp\t10\tEngineer\t4/5|\t",
		"| Stray Corp\t|11\tEngineer\t4/5\t",
		"",
	}, "\n"))
	apps := mustParseApplications(t, tempDir)
	if len(apps) != 2 {
		t.Fatalf("expected 2 applications, got %d: %+v", len(apps), apps)
	}
	if got := apps[1]; got.Number != 9 || got.Company != "Other Ltd" || got.Status != "Applied" {
		t.Errorf("row parsed as #%d %q %q, want #9 Other Ltd / Applied", got.Number, got.Company, got.Status)
	}
	if got := apps[0]; got.Number != 7 || got.Company != "Example Co" || got.Role != "Engineer" || got.Status != "Applied" {
		t.Errorf("row parsed as #%d %q %q %q, want #7 Example Co / Engineer / Applied", got.Number, got.Company, got.Role, got.Status)
	}
}

// A stray tab in Notes moves every column to its right, so a row that is complete
// only with its empty last cells is left out rather than shown under a number, or
// a status, that tracker-parse.mjs reads elsewhere.
func TestParseApplicationsSkipsTabRowWithAMovedColumn(t *testing.T) {
	for _, header := range []string{
		"| Notes | # | Company | Role | Score | Status | Report | URL |",
		"| # | Company | Role | Score | Notes | Status | Report | URL |",
	} {
		cells := map[string]string{"Notes": "called\t12", "#": "7", "Company": "Example Co", "Role": "Engineer", "Score": "4/5", "Status": "Applied"}
		row := func(notes string) string {
			var out []string
			for _, name := range strings.Split(strings.Trim(header, "| "), " | ") {
				if name == "Notes" {
					out = append(out, notes)
				} else {
					out = append(out, cells[name])
				}
			}
			return "| " + strings.Join(out, "\t")
		}
		tempDir, _ := writeTracker(t, strings.Join([]string{
			header, "|---|---|---|---|---|---|---|---|", row("called"), row(cells["Notes"]), "",
		}, "\n"))
		apps := mustParseApplications(t, tempDir)
		if len(apps) != 1 || apps[0].Number != 7 || apps[0].Status != "Applied" || apps[0].Notes != "called" {
			t.Errorf("%s: got %+v, want only #7 Applied with its own note", header, apps)
		}
	}
}

// A pipe row with an empty # cell keeps its columns, also when the header has a
// column of the user's own and the cell after # holds a number.
func TestParseApplicationsKeepsColumnsOfPipeRowWithEmptyNumber(t *testing.T) {
	tempDir, _ := writeTracker(t, strings.Join([]string{
		"| # | Score | Company | Role | Status | Contact |",
		"|---|-------|---------|------|--------|---------|",
		"|  | 4 | Example Co | Engineer | Applied | Sam |",
		"",
	}, "\n"))
	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 application, got %d", len(apps))
	}
	if got := apps[0]; !got.TrackerNumberMissing || got.Company != "Example Co" || got.Role != "Engineer" || got.Status != "Applied" {
		t.Errorf("row parsed as #%d (missing %v) %q %q %q, want no number, Example Co / Engineer / Applied",
			got.Number, got.TrackerNumberMissing, got.Company, got.Role, got.Status)
	}
}

// A pipe typed into Notes splits the cell, and the columns to its right moved: the
// note was cut and the row lost its posting URL. The cases are those of
// tests/tracker-parse-stray-pipe.test.mjs, apart from Notes left of #, which
// foldNotesPipes leaves alone, and rows with a cell typed after the link.
func TestParseApplicationsKeepsAStrayPipeInNotes(t *testing.T) {
	const (
		shipped = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |"
		row     = "| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Applied | ✅ | [1](reports/1-acme.md) | "
		jobURL  = "https://acme.test/jobs/1"
	)
	for name, tc := range map[string]struct{ header, row, notes, url string }{
		"shipped layout":          {shipped, row + "asked about C|C++ | " + jobURL + " |", "asked about C | C++", jobURL},
		"no closing pipe":         {shipped, row + "asked about C|C++ | " + jobURL, "asked about C | C++", jobURL},
		"no header":               {"", row + "asked about C|C++ |", "asked about C | C++", ""},
		"two pipes":               {shipped, row + "remote|hybrid|onsite | " + jobURL + " |", "remote | hybrid | onsite", jobURL},
		"no stray pipe":           {shipped, row + "asked about C++ | " + jobURL + " |", "asked about C++", jobURL},
		"a link in the note":      {shipped, row + "see|https://acme.test/faq | " + jobURL + " |", "see | https://acme.test/faq", jobURL},
		"an empty cell too many":  {shipped, row + "called | " + jobURL + " | |", "called", jobURL},
		"a cell after the link":   {shipped, row + "called | " + jobURL + " | ask Sam |", "called", jobURL},
		"a column no field reads": {strings.Replace(shipped, "URL", "Contact", 1), row + "called | Sam |", "called", ""},
		"a pipe beside a column no field reads": {
			strings.Replace(shipped, "URL", "Contact", 1), row + "asked about C|C++ | Sam |", "asked about C | C++", ""},
	} {
		t.Run(name, func(t *testing.T) {
			tempDir, _ := writeTracker(t, tc.header+"\n"+tc.row+"\n")
			apps := mustParseApplications(t, tempDir)
			if len(apps) != 1 {
				t.Fatalf("expected 1 application, got %d", len(apps))
			}
			got := apps[0]
			if got.Notes != tc.notes || got.JobURL != tc.url {
				t.Errorf("notes %q url %q, want %q and %q", got.Notes, got.JobURL, tc.notes, tc.url)
			}
			if got.Number != 1 || got.ReportNumber != "1" || got.Status != "Applied" {
				t.Errorf("row parsed as #%d report %q %q, want #1 report 1 Applied", got.Number, got.ReportNumber, got.Status)
			}
		})
	}
}

// With Status right of Notes, set-status.mjs finds the row by its folded cells but
// writes by position in the unfolded line, over the score. The status shown is sent
// as --expect-status, and the moved one gets this write refused.
func TestStatusWriteLeavesARowWithAStrayPipeLeftOfStatus(t *testing.T) {
	tempDir, path := writeTracker(t, strings.Join([]string{
		"| # | Date | Company | Role | Notes | Score | Status | PDF | Report |",
		"|---|---|---|---|---|---|---|---|---|",
		"| 7 | 2026-12-01 | Acme | Engineer | C|C++ | 4/5 | Evaluated | ❌ | — |",
		"",
	}, "\n"))
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	apps := mustParseApplications(t, tempDir)
	if len(apps) != 1 {
		t.Fatalf("expected 1 application, got %d", len(apps))
	}
	refused := UpdateApplicationStatus(tempDir, apps[0], "Interview")
	if refused == nil || !strings.Contains(refused.Error(), "reloaded, pick the status again") {
		t.Errorf("the status write must be refused, got %v", refused)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(after) != string(before) {
		t.Errorf("tracker changed:\n%s", after)
	}
}

// Each cell a status write is addressed or checked with keeps its row unfolded when
// it is right of Notes.
func TestFoldNotesPipesNeedsTheWriteCellsLeftOfNotes(t *testing.T) {
	row := []string{"C", "C++", "7"}
	for _, name := range []string{"num", "status", "report", "company", "role"} {
		if got := foldNotesPipes(row, map[string]int{"notes": 0, name: 1}, 2); !reflect.DeepEqual(got, row) {
			t.Errorf("%s right of Notes: got %q, want the row as it is", name, got)
		}
	}
	if got := foldNotesPipes(row, map[string]int{"notes": 0, "url": 1}, 2); !reflect.DeepEqual(got, []string{"C | C++", "7"}) {
		t.Errorf("only URL right of Notes: got %q, want the note folded", got)
	}
}

// describeTrackerLock reports whether a lock directory is still present, and
// who owns it if so.
//
// Exists because "did not resume after lock release" is the same message
// whether the lock was released and the waiter is merely slow, or the release
// failed and the waiter is stuck forever. Those need different fixes, and on a
// runner nobody can attach to, the test output is the only place that
// distinction can live.
func describeTrackerLock(dir string) string {
	info, err := os.Stat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return fmt.Sprintf("lock dir %s is gone, so the release worked and the waiter did not re-acquire within the budget", dir)
	}
	if err != nil {
		return fmt.Sprintf("lock dir %s could not be examined: %v", dir, err)
	}
	pid, token, startedAt, ownerErr := readNodeTrackerLockOwner(dir)
	if ownerErr != nil {
		return fmt.Sprintf("lock dir %s STILL EXISTS (mode %v); owner unreadable: %v", dir, info.Mode(), ownerErr)
	}
	return fmt.Sprintf("lock dir %s STILL EXISTS, held by pid %d token %s since %s — the release did not remove it",
		dir, pid, token, startedAt)
}

func TestReadFileHeadReturnsAtMostNBytes(t *testing.T) {
	dir := t.TempDir()
	big := filepath.Join(dir, "big.md")
	if err := os.WriteFile(big, bytes.Repeat([]byte("x"), 1<<20), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := readFileHead(big, reportHeaderBytes); err != nil || len(got) != reportHeaderBytes {
		t.Fatalf("big file: got %d bytes, err %v; want %d", len(got), err, reportHeaderBytes)
	}
	small := filepath.Join(dir, "small.md")
	if err := os.WriteFile(small, []byte("**URL:** https://x.test/1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := readFileHead(small, reportHeaderBytes); err != nil || string(got) != "**URL:** https://x.test/1\n" {
		t.Fatalf("small file: got %q, err %v", got, err)
	}
	if _, err := readFileHead(filepath.Join(dir, "missing.md"), reportHeaderBytes); err == nil {
		t.Fatal("missing file must be an error")
	}
	if _, err := readFileHead(dir, reportHeaderBytes); err == nil {
		t.Fatal("a directory must be an error, not an empty header")
	}
}

// The enrichment reads only each report's header, so a large report body
// changes nothing: a URL in the header is found, one past it is not.
func TestParseApplicationsReadsOnlyTheReportHeaderForURLs(t *testing.T) {
	tempDir, _ := writeTracker(t, `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-08-28 | Acme | Engineer | 4.0/5 | Evaluated | — | [1](../reports/001-acme.md) | header URL |
| 2 | 2026-08-28 | Globex | Engineer | 4.0/5 | Evaluated | — | [2](../reports/002-globex.md) | body URL |
`)
	reportsDir := filepath.Join(tempDir, "reports")
	if err := os.MkdirAll(reportsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := strings.Repeat("lorem ipsum dolor sit amet\n", 40_000)
	for name, content := range map[string]string{
		"001-acme.md":   "# Acme\n\n**URL:** https://jobs.example.com/header\n\n" + body,
		"002-globex.md": "# Globex\n\n" + body + "**URL:** https://jobs.example.com/body\n",
	} {
		if err := os.WriteFile(filepath.Join(reportsDir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	apps := mustParseApplications(t, tempDir)
	if len(apps) != 2 {
		t.Fatalf("expected 2 applications, got %d", len(apps))
	}
	if got := apps[0].JobURL; got != "https://jobs.example.com/header" {
		t.Errorf("header URL = %q, want it found", got)
	}
	if got := apps[1].JobURL; got != "" {
		t.Errorf("a URL past the header must not be used, got %q", got)
	}
}

func TestNormalizeStatusNegatedEvaluadoIsNotEvaluated(t *testing.T) {
	if got := NormalizeStatus("Evaluado"); got != "evaluated" {
		t.Fatalf("Evaluado = %q, want evaluated", got)
	}
	if got := NormalizeStatus("No evaluado"); got == "evaluated" {
		t.Fatalf("No evaluado normalized to evaluated")
	}
}

// A date joined by a hyphen is the form normalize-statuses.mjs accepts
// (`Contestada-2026-01-02`, tests/normalize-statuses-dated-cells.test.mjs), and
// tracker cells carry it. Left whole, the cell reached the alias match as
// "contestada-2026-01-02" and came back unknown, so the dashboard dropped it
// from the responded and active counts.
func TestNormalizeStatusHyphenJoinedDate(t *testing.T) {
	cases := map[string]string{
		"Contestada-2026-01-02":    "responded",
		"Respondida-2026-01-02":    "responded",
		"Evaluado-2026-01-02":      "evaluated",
		"**Interview**-2026-01-02": "interview",
		"Rechazado-2026-01-02":     "rejected",
	}
	for in, want := range cases {
		if got := NormalizeStatus(in); got != want {
			t.Fatalf("%q = %q, want %q", in, got, want)
		}
	}
	// The negated form still reads as no state at all, as it does undated.
	if got := NormalizeStatus("No evaluado-2026-05-01"); got == "evaluated" {
		t.Fatalf("No evaluado-2026-05-01 = evaluated")
	}
}

func TestNormalizeStatusDatedSpanishAliases(t *testing.T) {
	cases := map[string]string{
		"Contestada - 2026-05-01": "responded",
		"Respondida - 2026-05-01": "responded",
		"Evaluado - 2026-05-01":   "evaluated",
	}
	for in, want := range cases {
		if got := NormalizeStatus(in); got != want {
			t.Fatalf("%q = %q, want %q", in, got, want)
		}
	}
	if got := NormalizeStatus("No evaluado - 2026-05-01"); got == "evaluated" {
		t.Fatalf("No evaluado - date = evaluated")
	}
}
