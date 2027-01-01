package data

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func funnelRank(status string) int {
	switch NormalizeStatus(status) {
	case "applied", "timeout", "offline":
		return 1
	case "responded", "rejected":
		return 2
	case "assessment":
		return 3
	case "interview":
		return 4
	case "offer", "hired":
		return 5
	}
	return 0
}

// StatusLedger is what the dashboard needs from status-log.tsv, the
// append-only transition ledger beside the tracker
// ({tracker#}\t{date}\t{from}\t{to}\t{source}\t{note}, see DATA_CONTRACT.md).
type StatusLedger struct {
	// Reached is the highest funnel stage each tracker # ever reached, so a
	// row that moved on to Rejected still counts the Interview it had.
	Reached map[int]int
	// LatestDate is the date of each tracker #'s most recent surviving
	// transition — what the DATE column shows. Absent when the row has none.
	LatestDate map[int]string
}

// isLedgerDate reports whether s is a real calendar date written YYYY-MM-DD.
// An impossible day (2026-02-30) or another format is a bad line, not history:
// funnel-stages.mjs and funnel-velocity.mjs reject the same rows (#9547).
func isLedgerDate(s string) bool {
	if len(s) != 10 {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// ReadStatusLedger reads only the ledger beside the active tracker, including
// tracker overrides and the legacy root layout. Missing history is harmless;
// other read failures must not silently erase previously reached stages.
// A symlinked tracker is resolved first: set-status.mjs writes the ledger
// beside the tracker's real file, not beside the link (#5374).
func ReadStatusLedger(root string) (StatusLedger, error) {
	tracker := resolveTrackerPath(root)
	if canonical, err := canonicalPath(tracker); err == nil {
		tracker = canonical
	}
	content, err := os.ReadFile(filepath.Join(filepath.Dir(tracker), "status-log.tsv"))
	if errors.Is(err, os.ErrNotExist) {
		return StatusLedger{}, nil
	}
	if err != nil {
		return StatusLedger{}, fmt.Errorf("read funnel history: %w", err)
	}
	return parseStatusLedger(string(content)), nil
}

func parseFunnelHistory(content string) map[int]int {
	return parseStatusLedger(content).Reached
}

type ledgerObservation struct {
	to   string
	date string
}

type ledgerTransition struct {
	from string
	to   string
}

// parseStatusLedger folds the ledger once for both views.
//
// Reached mirrors parseStatusLogStages in funnel-stages.mjs, the rule
// stats.mjs and the web funnel use. Any line with a numeric tracker #, a real
// calendar date (YYYY-MM-DD) and non-empty from/to is a transition; a line
// with any other date is malformed and skipped, as both JS readers do. A `to`
// of "-" retracts the row's latest surviving transition, and when the row's
// next line restates a retracted stage as its `from`, that `from` proves
// nothing. Undoing a same-stage rewrite (Interview to Interview) retracts no
// stage. A `correction` line stands in for the latest transition with the
// same `to` and keeps that transition's `from`.
// Only the transitions that survive count, by both their from and to ranks,
// so a stage undone with set-status --undo leaves the funnel.
//
// LatestDate mirrors foldObservations in funnel-velocity.mjs rather than
// taking a plain maximum, because the ledger is append-only and corrects
// itself by appending: a `to` of "-" retracts the row's latest surviving
// observation (so a mis-click's later date does not linger), and a
// `correction` line re-dates the latest observation with the same target
// (so a transition moved to an earlier day actually moves). Source validity
// is deliberately not a gate here — for a display date a `backfill` line is
// still the best information there is.
func parseStatusLedger(content string) StatusLedger {
	transitions := make(map[int][]ledgerTransition)
	retracted := make(map[int]map[string]bool)
	timelines := make(map[int][]ledgerObservation)
	for _, line := range strings.Split(content, "\n") {
		c := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(c) < 4 {
			continue
		}
		for i := range c {
			c[i] = strings.TrimSpace(c[i])
		}
		if c[0] == "" || strings.IndexFunc(c[0], func(r rune) bool { return r < '0' || r > '9' }) >= 0 || !isLedgerDate(c[1]) || c[2] == "" || c[3] == "" {
			continue
		}
		num, err := strconv.Atoi(c[0])
		if err != nil {
			continue
		}
		source := ""
		if len(c) > 4 {
			source = c[4]
		}

		tr := transitions[num]
		if c[3] == "-" {
			if len(tr) > 0 {
				dropped := tr[len(tr)-1]
				tr = tr[:len(tr)-1]
				// A same-stage rewrite proves the stage either way, so undoing
				// it retracts nothing.
				if from, to := strings.ToUpper(dropped.from), strings.ToUpper(dropped.to); from != to {
					if retracted[num] == nil {
						retracted[num] = make(map[string]bool)
					}
					retracted[num][to] = true
				}
			}
		} else {
			step := ledgerTransition{from: c[2], to: c[3]}
			if retracted[num][strings.ToUpper(step.from)] {
				step.from = "-"
			}
			delete(retracted, num)
			corrected := false
			if source == "correction" {
				for i := len(tr) - 1; i >= 0; i-- {
					if tr[i].to == step.to {
						// A correction restates the date, not the history. Its
						// own from is ignored, so the corrected line keeps its.
						corrected = true
						break
					}
				}
			}
			if !corrected {
				tr = append(tr, step)
			}
		}
		transitions[num] = tr

		date, to := c[1], c[3]
		tl := timelines[num]
		switch {
		case to == "-":
			if len(tl) > 0 {
				tl = tl[:len(tl)-1]
			}
		case source == "correction":
			corrected := false
			for i := len(tl) - 1; i >= 0; i-- {
				if NormalizeStatus(tl[i].to) == NormalizeStatus(to) {
					tl[i].date = date
					corrected = true
					break
				}
			}
			if !corrected {
				tl = append(tl, ledgerObservation{to: to, date: date})
			}
		default:
			tl = append(tl, ledgerObservation{to: to, date: date})
		}
		timelines[num] = tl
	}

	reached := make(map[int]int)
	for num, tr := range transitions {
		for _, step := range tr {
			for _, status := range []string{step.from, step.to} {
				if rank := funnelRank(status); rank > reached[num] {
					reached[num] = rank
				}
			}
		}
	}

	latest := make(map[int]string, len(timelines))
	for num, tl := range timelines {
		for _, o := range tl {
			if o.date > latest[num] {
				latest[num] = o.date
			}
		}
		if latest[num] == "" {
			delete(latest, num)
		}
	}
	return StatusLedger{Reached: reached, LatestDate: latest}
}

// ApplyStatusDates stamps each row's latest ledger transition date onto
// StatusDate. Rows whose tracker # was synthesized (TrackerNumberMissing) are
// skipped: a display number must never join another row's ledger history.
func ApplyStatusDates(apps []model.CareerApplication, dates map[int]string) {
	if len(dates) == 0 {
		return
	}
	for i := range apps {
		if apps[i].TrackerNumberMissing {
			continue
		}
		if d, ok := dates[apps[i].Number]; ok {
			apps[i].StatusDate = d
		}
	}
}
