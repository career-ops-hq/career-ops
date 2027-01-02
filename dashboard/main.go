package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/santifer/career-ops/dashboard/internal/data"
	"github.com/santifer/career-ops/dashboard/internal/i18n"
	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
	"github.com/santifer/career-ops/dashboard/internal/ui/screens"
)

type viewState int

const (
	viewPipeline viewState = iota
	viewReport
	viewProgress
	viewStats
)

type appModel struct {
	pipeline        screens.PipelineModel
	viewer          screens.ViewerModel
	progress        screens.ProgressModel
	stats           screens.StatsModel
	state           viewState
	careerOpsPath   string
	theme           theme.Theme
	progressMetrics model.ProgressMetrics
	statsMetrics    model.StatsMetrics
	evaluatedCount  int
}

func (m *appModel) reloadPipelineData() {
	apps, trackerErr := data.ParseApplications(m.careerOpsPath)
	if trackerErr != nil {
		// Retain every derived value and surface the failure, the same way the
		// status-ledger read below does. Rebuilding from a failed read would
		// empty the pipeline AND drop every rate to 0% through
		// ComputeProgressMetrics, so the screen would report an empty, failing
		// search because a file could not be opened.
		m.reloadPendingRows()
		m.pipeline, _ = m.pipeline.Update(screens.PipelineTrackerFailedMsg{Err: trackerErr.Error()})
		return
	}
	metrics := data.ComputeMetrics(apps)
	ledger, historyErr := data.ReadStatusLedger(m.careerOpsPath)
	if historyErr == nil {
		m.progressMetrics = data.ComputeProgressMetrics(apps, ledger.Reached)
	}
	// After a failed ledger read LatestDate is nil, so the DATE column falls
	// back to each row's tracker date while current statuses still refresh.
	data.ApplyStatusDates(apps, ledger.LatestDate)
	m.pipeline = m.pipeline.WithReloadedData(apps, metrics)
	m.reloadPendingRows()
	enrichArchetypes(m.careerOpsPath, apps, &m.pipeline)
	archetypes, profileErr := data.LoadProfileArchetypes(m.careerOpsPath)
	if profileErr == nil {
		m.statsMetrics = data.ComputeStatsMetrics(apps, archetypes)
		// Count only apps with a score so the header reflects evaluated
		// offers. It sits beside statsMetrics, so it stays with them.
		m.evaluatedCount = 0
		for _, a := range apps {
			if a.Score > 0 {
				m.evaluatedCount++
			}
		}
	}
	// Refresh current statuses, but retain what a failed read feeds and say
	// so in the TUI after rebuilding the pipeline.
	if historyErr != nil || profileErr != nil {
		var degraded screens.PipelineReloadDegradedMsg
		if historyErr != nil {
			degraded.HistoryErr = historyErr.Error()
		}
		if profileErr != nil {
			degraded.ProfileErr = profileErr.Error()
		}
		m.pipeline, _ = m.pipeline.Update(degraded)
	}
}

// reloadPendingRows re-reads the Inbox tab's rows (#5269) from
// data/pipeline.md and the batch files. It runs only with a tracker reload
// (startup, `r`, after a status write): there is no timer. A failed read keeps
// the rows already shown and says why.
func (m *appModel) reloadPendingRows() {
	rows, err := data.LoadPendingRows(m.careerOpsPath)
	if err != nil {
		m.pipeline, _ = m.pipeline.Update(screens.PipelinePendingFailedMsg{Err: err.Error()})
		return
	}
	m.pipeline.SetPendingRows(rows)
}

// enrichArchetypes lazy-loads each app's report-derived archetype (used by
// the stats screen's breakdown table) and, as a side effect, primes the
// pipeline model's report preview cache the same way main()'s startup loop
// does — so a manual refresh doesn't blank out report previews.
func enrichArchetypes(careerOpsPath string, apps []model.CareerApplication, pm *screens.PipelineModel) {
	for i := range apps {
		if apps[i].ReportPath == "" {
			continue
		}
		archetype, tldr, remote, comp := data.LoadReportSummary(careerOpsPath, apps[i].ReportPath)
		// Only overwrite when the report actually supplies a non-empty archetype;
		// preserve any value already derived from the tracker.
		if archetype != "" {
			apps[i].Archetype = archetype
		}
		if archetype != "" || tldr != "" || remote != "" || comp != "" {
			pm.EnrichReport(apps[i].ReportPath, archetype, tldr, remote, comp)
		}
	}
}

func (m appModel) Init() tea.Cmd {
	return nil
}

// Update manages global app state and routes incoming messages to active screens.
func (m appModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	if keyMsg, ok := msg.(tea.KeyMsg); ok {
		switch keyMsg.String() {
		case "t", "T":
			// Toggle language globally, unless the user is actively typing in a text input field
			if !(m.state == viewPipeline && m.pipeline.IsTextInputActive()) {
				i18n.ToggleLang()
			}
		}
	}

	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.pipeline.Resize(msg.Width, msg.Height)
		if m.state == viewReport {
			m.viewer.Resize(msg.Width, msg.Height)
		}
		if m.state == viewProgress {
			m.progress.Resize(msg.Width, msg.Height)
		}
		if m.state == viewStats {
			m.stats.Resize(msg.Width, msg.Height)
		}
		pm, cmd := m.pipeline.Update(msg)
		m.pipeline = pm
		return m, cmd

	case screens.PipelineClosedMsg:
		return m, tea.Quit

	case screens.PipelineLoadReportMsg:
		archetype, tldr, remote, comp := data.LoadReportSummary(msg.CareerOpsPath, msg.ReportPath)
		m.pipeline.EnrichReport(msg.ReportPath, archetype, tldr, remote, comp)
		return m, nil

	case screens.PipelineUpdateStatusMsg:
		err := data.UpdateApplicationStatus(msg.CareerOpsPath, msg.App, msg.NewStatus)
		m.reloadPipelineData()
		if err != nil {
			m.pipeline, _ = m.pipeline.Update(screens.StatusUpdateFailedMsg{Err: err.Error()})
		} else if data.NormalizeStatus(msg.NewStatus) == "hired" {
			m.pipeline, _ = m.pipeline.StartHiredFlow(msg.App)
		}
		return m, nil

	case screens.PipelineUpdateStatusAndNotesMsg:
		// Issue 1380: atomic status + notes write from the discard reason picker.
		err := data.UpdateApplicationStatusAndNotes(msg.CareerOpsPath, msg.App, msg.NewStatus, msg.NotesAppend)
		m.reloadPipelineData()
		if err != nil {
			m.pipeline, _ = m.pipeline.Update(screens.StatusUpdateFailedMsg{Err: err.Error()})
		}
		return m, nil

	case screens.PipelineRefreshMsg:
		m.reloadPipelineData()
		return m, nil

	case screens.PipelineOpenReportMsg:
		m.viewer = screens.NewViewerModel(
			m.theme,
			m.careerOpsPath,
			msg.Path, msg.Title,
			m.pipeline.Width(), m.pipeline.Height(),
			msg.App,
		)
		m.state = viewReport
		return m, nil

	case screens.ViewerClosedMsg:
		m.state = viewPipeline
		return m, nil

	case screens.ViewerOpenCoverLetterMsg:
		return m, openLocalPDFCmd(pdfAllowedRoots(m.careerOpsPath), msg.Path)

	case screens.ViewerUpdateStatusMsg:
		normalized := data.NormalizeStatus(msg.NewStatus)
		if normalized == "discarded" || normalized == "skip" {
			m.state = viewPipeline
			m.pipeline, _ = m.pipeline.StartDiscardReasonFlow(msg.App, msg.NewStatus)
			m.reloadPipelineData()
			return m, nil
		}

		err := data.UpdateApplicationStatus(m.careerOpsPath, msg.App, msg.NewStatus)
		m.reloadPipelineData()
		if err != nil {
			// A sidecar failure can follow a successful tracker write. Reflect
			// the persisted status, retaining the old one if it cannot be read
			// or the row's identity is no longer unique. Re-find the row by the
			// same identity the write addressed it with, which for a row with no
			// report link is its tracker #.
			if data.HasTrackerIdentity(msg.App) {
				savedStatus, matches := "", 0
				// A failed re-read leaves matches at 0, so the displayed status
				// stays as it was — which is what the comment above promises.
				saved, _ := data.ParseApplications(m.careerOpsPath)
				for _, app := range saved {
					if data.SameTrackerRow(app, msg.App) {
						savedStatus = app.Status
						matches++
					}
				}
				if matches == 1 {
					m.viewer.UpdateAppStatus(savedStatus)
				}
			}
			m.viewer, _ = m.viewer.Update(screens.StatusUpdateFailedMsg{Err: err.Error()})
			return m, nil
		}
		m.viewer.UpdateAppStatus(msg.NewStatus)
		if normalized == "hired" {
			m.state = viewPipeline
			m.pipeline, _ = m.pipeline.StartHiredFlow(msg.App)
		}
		return m, nil

	case screens.PipelineOpenProgressMsg:
		m.progress = screens.NewProgressModel(
			m.theme,
			m.progressMetrics,
			m.pipeline.Width(), m.pipeline.Height(),
		)
		m.state = viewProgress
		return m, nil

	case screens.ProgressClosedMsg:
		m.state = viewPipeline
		return m, nil

	case screens.PipelineOpenStatsMsg:
		m.stats = screens.NewStatsModel(
			m.theme,
			m.statsMetrics,
			m.evaluatedCount,
			m.pipeline.Width(), m.pipeline.Height(),
		)
		m.state = viewStats
		return m, nil

	case screens.StatsClosedMsg:
		m.state = viewPipeline
		return m, nil

	case screens.PipelineOpenURLMsg:
		return m, openExternalURLCmd(msg.URL)

	case screens.PipelineOpenPDFMsg:
		return m, openLocalPDFCmd(pdfAllowedRoots(m.careerOpsPath), msg.Path)

	case screens.PipelineCopyPDFPathMsg:
		return m, copyPathCmd(msg.Path)

	case screens.PipelineClipboardResultMsg:
		// The copy runs asynchronously and the user may have left the pipeline
		// meanwhile; the flash belongs to the pipeline whatever screen is shown.
		pm, cmd := m.pipeline.Update(msg)
		m.pipeline = pm
		return m, cmd

	case screens.PipelineGeneratePDFMsg:
		return m, runGeneratePDF(msg)

	case screens.PipelineQueueEvalMsg:
		return m, runQueueEval(msg)

	case screens.PipelineQueueEvalDoneMsg:
		// Re-read the Inbox first, so the row's status cell shows what
		// batch-input.tsv now records, then let the screen flash the outcome.
		m.reloadPendingRows()
		pm, cmd := m.pipeline.Update(msg)
		m.pipeline = pm
		return m, cmd

	case screens.PipelineSkipMsg:
		return m, runInboxSkip(msg)

	case screens.PipelineRankMsg:
		return m, runInboxRank(msg)

	case screens.PipelineRankDoneMsg:
		// Re-read the Inbox first, so the new scores show and the screen can
		// count what the run ranked, then let it flash the outcome.
		m.reloadPendingRows()
		pm, cmd := m.pipeline.Update(msg)
		m.pipeline = pm
		return m, cmd

	case screens.PipelineSkipDoneMsg:
		// Re-read the Inbox first, so a skipped row leaves it and a restored
		// row comes back, then let the screen flash the outcome.
		m.reloadPendingRows()
		pm, cmd := m.pipeline.Update(msg)
		m.pipeline = pm
		return m, cmd

	default:
		if m.state == viewReport {
			vm, cmd := m.viewer.Update(msg)
			m.viewer = vm
			return m, cmd
		}
		if m.state == viewProgress {
			pg, cmd := m.progress.Update(msg)
			m.progress = pg
			return m, cmd
		}
		if m.state == viewStats {
			sm, cmd := m.stats.Update(msg)
			m.stats = sm
			return m, cmd
		}
		pm, cmd := m.pipeline.Update(msg)
		m.pipeline = pm
		return m, cmd
	}
}

// openRunCmd wraps an external opener as a tea.Cmd, surfacing failures back to
// the active screen so alt-screen mode never drops errors into stderr (#3913).
func openRunCmd(target string, opener func() error) tea.Cmd {
	return func() tea.Msg {
		if err := opener(); err != nil {
			return screens.PipelineOpenFailedMsg{Target: target, Err: err.Error()}
		}
		return nil
	}
}

// openCmd wraps openWithDefaultApp (OS-specific) as a tea.Cmd. Shared by direct
// callers and fallback tests.
func openCmd(target string) tea.Cmd {
	return openRunCmd(target, func() error { return openWithDefaultApp(target) })
}

func openExternalURLCmd(rawURL string) tea.Cmd {
	return openRunCmd(rawURL, func() error { return openExternalURL(rawURL) })
}

func openLocalPDFCmd(allowedRoots []string, rawPath string) tea.Cmd {
	return openRunCmd(rawPath, func() error { return openLocalPDF(allowedRoots, rawPath) })
}

// runGeneratePDF runs the checkout's generate-pdf.mjs against the selected data root,
// opens the resulting PDF on success, and reports the outcome back to the
// pipeline screen as a PipelinePDFGeneratedMsg. Runs in a tea.Cmd goroutine,
// so the UI stays responsive while Chromium renders.
func runGeneratePDF(msg screens.PipelineGeneratePDFMsg) tea.Cmd {
	return func() tea.Msg {
		script, err := data.CheckoutScriptPath("generate-pdf.mjs")
		if err != nil {
			return screens.PipelinePDFGeneratedMsg{Err: err.Error()}
		}
		root, err := filepath.Abs(msg.CareerOpsPath)
		if err != nil {
			return screens.PipelinePDFGeneratedMsg{Err: err.Error()}
		}
		if !data.IsSafeRepoRelativePath(msg.HTMLPath) || !data.IsSafeRepoRelativePath(msg.PDFPath) {
			return screens.PipelinePDFGeneratedMsg{Err: "refusing to generate PDF outside workspace"}
		}
		if hasControlChars(msg.Format) || hasControlChars(msg.ReportNumber) {
			return screens.PipelinePDFGeneratedMsg{Err: "PDF generation arguments contain control characters"}
		}
		pdfAbs := filepath.Join(root, filepath.FromSlash(msg.PDFPath))
		args := []string{script, filepath.Join(root, filepath.FromSlash(msg.HTMLPath)), pdfAbs}
		if msg.Format != "" {
			args = append(args, "--format="+msg.Format)
		}
		if msg.ReportNumber != "" {
			args = append(args, "--report="+msg.ReportNumber)
		}
		cmd := exec.Command("node", args...)
		cmd.Dir = filepath.Dir(script)
		cmd.Env = append(cmd.Environ(), "CAREER_OPS_ROOT="+root)
		// Preserve relative overrides before changing the child's working directory.
		if tracker := resolveEnvPath(os.Getenv("CAREER_OPS_TRACKER")); tracker != "" {
			cmd.Env = append(cmd.Env, "CAREER_OPS_TRACKER="+tracker)
		}
		if index := os.Getenv("CAREER_OPS_PDF_INDEX"); index != "" {
			absolute, err := filepath.Abs(index)
			if err != nil {
				return screens.PipelinePDFGeneratedMsg{Err: err.Error()}
			}
			cmd.Env = append(cmd.Env, "CAREER_OPS_PDF_INDEX="+absolute)
		}
		// A render over a warn-only page budget exits 0 but writes nothing to
		// the PDF path: the PDF went to a sibling .overflow.pdf draft (#6377).
		// Opening the path would then show the previous PDF, or nothing, as
		// "generated". A PDF this render wrote is a new file there.
		// Only a missing file is an expected absence; any other stat error is
		// reported as itself rather than read as "no previous PDF" (which
		// would open whatever the render left) or "wrote nothing".
		before, beforeErr := os.Stat(pdfAbs)
		if beforeErr != nil && !errors.Is(beforeErr, fs.ErrNotExist) {
			return screens.PipelinePDFGeneratedMsg{Err: fmt.Sprintf("cannot read the PDF path: %v", beforeErr)}
		}
		out, err := cmd.CombinedOutput()
		if err != nil {
			return screens.PipelinePDFGeneratedMsg{Err: summarizeCmdError(err, out)}
		}
		after, afterErr := os.Stat(pdfAbs)
		if afterErr != nil && !errors.Is(afterErr, fs.ErrNotExist) {
			return screens.PipelinePDFGeneratedMsg{Err: fmt.Sprintf("cannot read the PDF path: %v", afterErr)}
		}
		if afterErr != nil || !pdfWrittenBetween(before, after) {
			return screens.PipelinePDFGeneratedMsg{Err: summarizeUndelivered(out, pdfAbs)}
		}
		if err := openLocalPDF([]string{root}, pdfAbs); err != nil {
			return screens.PipelinePDFGeneratedMsg{Err: fmt.Sprintf("PDF generated but could not open: %v", err)}
		}
		return screens.PipelinePDFGeneratedMsg{Path: pdfAbs}
	}
}

// Exit statuses the Inbox scripts give besides 0 and 1. They must equal
// URL_EXIT in sync-batch-input.mjs, SKIP_EXIT in inbox-skip.mjs and RANK_EXIT
// in rank-pipeline.mjs; inbox_exit_codes_test.go reads the scripts and fails
// when they differ.
const (
	queueExitAlreadyQueued = 3 // URL_EXIT.ALREADY_QUEUED
	queueExitNotPending    = 4 // URL_EXIT.NOT_PENDING
	skipExitUnchanged      = 3 // SKIP_EXIT.UNCHANGED
	skipExitNotPending     = 4 // SKIP_EXIT.NOT_PENDING
	rankExitNotPending     = 4 // RANK_EXIT.NOT_PENDING
)

// queueEvalTimeout bounds a queue request. The script takes the batch-input
// lock, which a running full sync can hold for a moment, and nothing else.
var queueEvalTimeout = 30 * time.Second

// runQueueEval queues one Inbox row (#5269) by running the checkout's
// sync-batch-input.mjs with --url. It appends that row to batch-input.tsv and
// nothing else: it starts no evaluation, and the dashboard never runs
// batch/batch-runner.sh. --input and --state are left to the script's
// defaults, beside batch-runner.sh in the checkout, because those are the
// files the runner reads. --pipeline is the file the Inbox shows.
func runQueueEval(msg screens.PipelineQueueEvalMsg) tea.Cmd {
	return func() tea.Msg {
		done := screens.PipelineQueueEvalDoneMsg{URL: msg.URL}
		script, err := data.CheckoutScriptPath("sync-batch-input.mjs")
		if err != nil {
			done.Err = err.Error()
			return done
		}
		root, err := filepath.Abs(msg.CareerOpsPath)
		if err != nil {
			done.Err = err.Error()
			return done
		}
		// The equals form keeps a value that starts with "-" from being read
		// as a flag.
		args := []string{script, "--url=" + msg.URL, "--pipeline=" + data.PendingPipelinePath(root)}
		ctx, cancel := context.WithTimeout(context.Background(), queueEvalTimeout)
		defer cancel()
		cmd := exec.CommandContext(ctx, "node", args...)
		cmd.Dir = filepath.Dir(script)
		cmd.Env = append(cmd.Environ(), "CAREER_OPS_ROOT="+root)
		out, err := cmd.CombinedOutput()
		if ctx.Err() != nil {
			done.Err = "sync-batch-input.mjs timed out; reload to check whether the row was queued"
			return done
		}
		// The script's --url exit statuses (URL_EXIT in sync-batch-input.mjs):
		// 3 nothing to queue, 4 not a Pending row it can read.
		var exitErr *exec.ExitError
		switch {
		case err == nil:
		case errors.As(err, &exitErr) && exitErr.ExitCode() == queueExitAlreadyQueued:
			done.Already = true
		case errors.As(err, &exitErr) && exitErr.ExitCode() == queueExitNotPending:
			done.Unreadable = true
		default:
			done.Err = summarizeCmdError(err, out)
		}
		return done
	}
}

// inboxSkipTimeout bounds a skip or undo. The script waits for the pipeline
// lock, which a running scan can hold for a moment, and nothing else.
var inboxSkipTimeout = 30 * time.Second

// runInboxSkip skips one Inbox row (#5269), or with msg.Undo puts it back, by
// running the checkout's inbox-skip.mjs. Its write is lib/inbox-skip.mjs, the
// code the web inbox's Skip runs, so both change data/pipeline.md the same way
// under the same lock. --pipeline is the file the Inbox shows.
func runInboxSkip(msg screens.PipelineSkipMsg) tea.Cmd {
	return func() tea.Msg {
		done := screens.PipelineSkipDoneMsg{URL: msg.URL, Undo: msg.Undo}
		script, err := data.CheckoutScriptPath("inbox-skip.mjs")
		if err != nil {
			done.Err = err.Error()
			return done
		}
		root, err := filepath.Abs(msg.CareerOpsPath)
		if err != nil {
			done.Err = err.Error()
			return done
		}
		// The equals form keeps a value that starts with "-" from being read
		// as a flag.
		args := []string{script, "--url=" + msg.URL, "--pipeline=" + data.PendingPipelinePath(root)}
		if msg.Undo {
			args = append(args, "--undo")
		}
		ctx, cancel := context.WithTimeout(context.Background(), inboxSkipTimeout)
		defer cancel()
		cmd := exec.CommandContext(ctx, "node", args...)
		cmd.Dir = filepath.Dir(script)
		cmd.Env = append(cmd.Environ(), "CAREER_OPS_ROOT="+root)
		out, err := cmd.CombinedOutput()
		if ctx.Err() != nil {
			done.Err = "inbox-skip.mjs timed out; reload to check the row"
			return done
		}
		// The script's exit statuses (SKIP_EXIT in inbox-skip.mjs): 3 nothing
		// to change, 4 no Pending row with that URL as its first cell.
		var exitErr *exec.ExitError
		switch {
		case err == nil:
		case errors.As(err, &exitErr) && exitErr.ExitCode() == skipExitUnchanged:
			done.Unchanged = true
		case errors.As(err, &exitErr) && exitErr.ExitCode() == skipExitNotPending:
			done.Unreadable = true
		default:
			done.Err = summarizeCmdError(err, out)
		}
		return done
	}
}

// inboxRankTimeout bounds a rank run. rank-pipeline.mjs calls the CLI once per
// ten rows, each call bounded by CAREER_OPS_RANK_TIMEOUT_MS (180 s by
// default), so twenty rows take two calls.
var inboxRankTimeout = 15 * time.Minute

// runInboxRank ranks Inbox rows (#5269) by running the checkout's
// rank-pipeline.mjs: with --url the one row, otherwise up to msg.Limit
// unranked rows. The script asks the agent CLI for one answer, with tools
// off where the CLI has a switch for it, and writes each `rank:` cell into data/pipeline.md under the pipeline lock. The
// screen has asked before sending this, because the run spends tokens.
func runInboxRank(msg screens.PipelineRankMsg) tea.Cmd {
	return func() tea.Msg {
		done := screens.PipelineRankDoneMsg{URL: msg.URL}
		script, err := data.CheckoutScriptPath("rank-pipeline.mjs")
		if err != nil {
			done.Err = err.Error()
			return done
		}
		root, err := filepath.Abs(msg.CareerOpsPath)
		if err != nil {
			done.Err = err.Error()
			return done
		}
		// The equals form keeps a value that starts with "-" from being read
		// as a flag. The script reads data/pipeline.md under CAREER_OPS_ROOT,
		// the file the Inbox shows.
		args := []string{script}
		if msg.URL != "" {
			args = append(args, "--url="+msg.URL)
		} else {
			args = append(args, fmt.Sprintf("--limit=%d", msg.Limit))
		}
		ctx, cancel := context.WithTimeout(context.Background(), inboxRankTimeout)
		defer cancel()
		cmd := exec.CommandContext(ctx, "node", args...)
		cmd.Dir = filepath.Dir(script)
		cmd.Env = append(cmd.Environ(), "CAREER_OPS_ROOT="+root)
		out, err := cmd.CombinedOutput()
		if ctx.Err() != nil {
			done.Err = "rank-pipeline.mjs timed out; reload to see which rows were ranked"
			return done
		}
		// The script's --url exit status (RANK_EXIT in rank-pipeline.mjs): 4
		// no unranked Pending row has that URL as its first cell.
		var exitErr *exec.ExitError
		switch {
		case err == nil:
		case msg.URL != "" && errors.As(err, &exitErr) && exitErr.ExitCode() == rankExitNotPending:
			done.NotPending = true
		default:
			done.Err = summarizeCmdError(err, out)
		}
		return done
	}
}

// pdfWrittenBetween reports whether the PDF at the path is a file the render
// left there: generate-pdf.mjs writes a temp file and renames it into place,
// so a delivered PDF is a different file (and has a new modification time and
// usually a new size), while a kept previous PDF is the same file as before.
// The identity check covers a filesystem whose timestamps are too coarse to
// tell a same-sized rerender apart.
func pdfWrittenBetween(before, after fs.FileInfo) bool {
	if after == nil {
		return false
	}
	if before == nil {
		return true
	}
	return !os.SameFile(before, after) || !after.ModTime().Equal(before.ModTime()) || after.Size() != before.Size()
}

// reOverflowDraftLine finds the draft generate-pdf.mjs names when a render
// ran over its page budget, so the help bar can point at the file to inspect.
var reOverflowDraftLine = regexp.MustCompile(`Overflow draft: (.*?\.overflow(?:-\d+)?\.pdf) \(`)

// rePageBudgetLine is the page-count sentence of the same warning.
var rePageBudgetLine = regexp.MustCompile(`CV is \d+ pages?; the allowed maximum is \d+ pages?\.`)

// summarizeUndelivered is the help-bar line for a render that exited 0 but
// wrote nothing to the PDF path. It leads with the page counts and the
// outcome, and names the draft this render wrote, so the user does not open an
// older one.
func summarizeUndelivered(out []byte, pdfAbs string) string {
	budget := rePageBudgetLine.FindString(string(out))
	draft := ""
	if m := reOverflowDraftLine.FindStringSubmatch(string(out)); m != nil {
		draft = filepath.Base(m[1])
	}
	if budget == "" && draft == "" {
		return fmt.Sprintf("generate-pdf.mjs reported success but wrote nothing to %s", filepath.Base(pdfAbs))
	}
	if budget == "" {
		budget = "The CV is over its page budget."
	}
	if draft == "" {
		return budget + " No PDF was written; the over-budget render was kept as an .overflow.pdf draft beside it."
	}
	return fmt.Sprintf("%s No PDF was written; the over-budget draft is %s.", budget, draft)
}

// summarizeCmdError condenses a failed command into one help-bar-sized line:
// the last non-empty output line when there is one (generate-pdf.mjs prints
// its error there), otherwise the exec error itself.
func summarizeCmdError(err error, out []byte) string {
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if line := strings.TrimSpace(lines[i]); line != "" {
			return line
		}
	}
	return err.Error()
}

func (m appModel) View() string {
	switch m.state {
	case viewReport:
		return m.viewer.View()
	case viewProgress:
		return m.progress.View()
	case viewStats:
		return m.stats.View()
	default:
		return m.pipeline.View()
	}
}

// getRepoRoot defers to internal/data, which already walks up from cwd looking
// for path-resolver.mjs and is the function a relative CAREER_OPS_TRACKER
// resolves through.
//
// This used to be a second, shorter search — cwd and cwd's PARENT, then a
// silent fallback to cwd — so from anywhere deeper the data root and the
// tracker could anchor to different directories. One walker, one answer.
func getRepoRoot() string {
	root, err := data.FindRepoRoot()
	if err != nil {
		// The checkout could not be examined, which is not the same as not
		// being there. Say so: everything below resolves against this.
		fmt.Fprintf(os.Stderr, "Warning: %v\n", err)
	}
	if root != "" {
		return root
	}
	cwd, wdErr := os.Getwd()
	if wdErr != nil {
		return "."
	}
	return cwd
}

func resolveEnvPath(envVal string) string {
	trimmed := strings.TrimSpace(envVal)
	if trimmed == "" {
		return ""
	}
	if filepath.IsAbs(trimmed) {
		return filepath.Clean(trimmed)
	}
	root, err := data.FindRepoRoot()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Warning: %v\n", err)
	}
	if root == "" {
		// Anchoring to cwd here is a guess, and what is being guessed at is
		// which tracker to read. Getting it wrong is invisible: the dashboard
		// shows one file while every .mjs writer uses another, and neither side
		// reports anything. The guess is still made — exiting would be worse
		// for a user whose layout we cannot see — but it is said out loud, with
		// the absolute path the reader can check.
		cwd, wdErr := os.Getwd()
		if wdErr != nil {
			return filepath.Clean(trimmed)
		}
		resolved := filepath.Clean(filepath.Join(cwd, trimmed))
		fmt.Fprintf(os.Stderr,
			"Warning: no career-ops checkout found above the working directory or the executable, "+
				"so the relative path %q was resolved against the working directory: %s\n"+
				"         The .mjs scripts resolve it against the repository root, so they may be using a "+
				"different tracker. Pass an absolute path or --path to be sure.\n",
			trimmed, resolved)
		return resolved
	}
	return filepath.Clean(filepath.Join(root, trimmed))
}

// flagWasSet reports whether name was given on the command line.
func flagWasSet(name string) bool {
	set := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == name {
			set = true
		}
	})
	return set
}

func main() {
	defaultPath, defaultErr := defaultDataRoot()
	pathFlag := flag.String("path", defaultPath, "Path to career-ops directory")
	langFlag := flag.String("lang", "", "Language for UI (en, tr, es, nb). Defaults to auto-detect/en.")
	flag.Parse()
	if defaultErr != nil && !flagWasSet("path") {
		fmt.Fprintf(os.Stderr, "Error: %v\n", defaultErr)
		os.Exit(1)
	}

	careerOpsPath := *pathFlag

	if *langFlag != "" {
		i18n.SetLang(*langFlag)
	} else if lang := profileOutputLanguage(careerOpsPath); lang != "" {
		i18n.SetLang(lang)
	} else if os.Getenv("LANG") != "" {
		i18n.SetLang(os.Getenv("LANG"))
	}

	// Load applications
	apps, trackerErr := data.ParseApplications(careerOpsPath)
	if trackerErr != nil {
		// Absent is a first run and keeps the original wording. Anything else is
		// a file that IS there and could not be opened, and saying "could not
		// find" sent the user looking for a file sitting in front of them.
		if errors.Is(trackerErr, fs.ErrNotExist) {
			fmt.Fprintf(os.Stderr, "Error: could not find applications.md in %s or %s/data/\n", careerOpsPath, careerOpsPath)
		} else {
			fmt.Fprintf(os.Stderr, "Error: %v\n", trackerErr)
		}
		os.Exit(1)
	}

	// Compute metrics
	ledger, err := data.ReadStatusLedger(careerOpsPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	data.ApplyStatusDates(apps, ledger.LatestDate)
	metrics := data.ComputeMetrics(apps)
	progressMetrics := data.ComputeProgressMetrics(apps, ledger.Reached)

	// Batch-load all report summaries
	t := theme.NewTheme("auto")
	pm := screens.NewPipelineModel(t, apps, metrics, careerOpsPath, 120, 40)

	enrichArchetypes(careerOpsPath, apps, &pm)
	archetypes, err := data.LoadProfileArchetypes(careerOpsPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	statsMetrics := data.ComputeStatsMetrics(apps, archetypes)

	m := appModel{
		pipeline:        pm,
		careerOpsPath:   careerOpsPath,
		theme:           t,
		progressMetrics: progressMetrics,
		statsMetrics:    statsMetrics,
		evaluatedCount: func() int {
			n := 0
			for _, a := range apps {
				if a.Score > 0 {
					n++
				}
			}
			return n
		}(),
	}
	m.reloadPendingRows()

	p := tea.NewProgram(m, tea.WithAltScreen())
	if _, err := p.Run(); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
}

// profileLanguageRe matches the `output:` key inside the top-level `language:`
// block of config/profile.yml.
var profileLanguageRe = regexp.MustCompile(`(?m)^language:\s*\n(?:[ \t]+.*\n|[ \t]*\n)*?[ \t]+output:[ \t]*["']?([A-Za-z_-]+)`)

// profilePath mirrors path-resolver.mjs getProfilePath(): a non-blank
// CAREER_OPS_PROFILE wins over <root>/config/profile.yml. Reading the data-root
// profile while the .mjs report writers use the override would label the dashboard
// in one language and the reports in another. getProfilePath() resolves a
// relative value against the working directory. The checkout stands in for it
// here: npm run serve:dashboard starts the dashboard in dashboard/, while the
// .mjs scripts and the dashboard's node children run from the checkout. With no
// checkout above the working directory or the binary, the working directory is
// what getProfilePath() uses, so this does not go through resolveEnvPath, whose
// warning is about the tracker and suggests --path, which does not move this file.
func profilePath(root string) string {
	override := strings.TrimSpace(os.Getenv("CAREER_OPS_PROFILE"))
	if override == "" {
		return filepath.Join(root, "config", "profile.yml")
	}
	if filepath.IsAbs(override) {
		return filepath.Clean(override)
	}
	checkout, err := data.FindRepoRoot()
	if err != nil {
		// The checkout could not be examined, which is not the same as not
		// being there, so the working-directory fallback below may be wrong.
		fmt.Fprintf(os.Stderr, "Warning: %v\n", err)
	}
	if checkout != "" {
		return filepath.Join(checkout, override)
	}
	if abs, err := filepath.Abs(override); err == nil {
		return abs
	}
	return filepath.Clean(override)
}

// profileOutputLanguage returns language.output from the candidate's profile
// (see profilePath), or "" when the file or the key is missing. The dashboard
// then shows its labels in the same language as the reports. A light regex is
// enough here: only one scalar is read, and any parse miss falls back to $LANG.
func profileOutputLanguage(root string) string {
	raw, err := os.ReadFile(profilePath(root))
	if err != nil {
		return ""
	}
	m := profileLanguageRe.FindSubmatch(raw)
	if m == nil {
		return ""
	}
	return string(m[1])
}
