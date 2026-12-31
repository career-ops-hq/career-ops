package data

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func TestDashboardStatusLifecycleMatchesCLIAndWeb(t *testing.T) {
	for _, caller := range []string{"dashboard", "cli", "web"} {
		t.Run(caller, func(t *testing.T) {
			t.Setenv("CAREER_OPS_TRACKER", "")
			t.Setenv("CAREER_OPS_TRACKER_LOCK", "")
			t.Setenv("CAREER_OPS_FOLLOWUPS_LOCK", "")
			before := statusTargetHeader + strings.Replace(statusTargetRow, "| Applied |", "| Evaluated |", 1)
			root, tracker := writeTracker(t, before)
			// The explicit dashboard --path must win over inherited data root settings.
			decoy := t.TempDir()
			t.Setenv("CAREER_OPS_ROOT", decoy)
			t.Setenv("CAREER_OPS_DATA_DIR", decoy)
			update := func(status, note string) {
				t.Helper()
				if caller == "dashboard" {
					if err := UpdateApplicationStatusAndNotes(root, model.CareerApplication{Number: 42, ReportNumber: "7"}, status, note); err != nil {
						t.Fatal(err)
					}
					return
				}
				args := []string{filepath.Join(getRepoRoot(), "set-status.mjs"), "--row", "42", status, "--json"}
				if note != "" {
					args = append(args, "--note", note)
				}
				if caller == "web" {
					args = append(args, "--source", "web")
				}
				cmd := exec.Command("node", args...)
				cmd.Env = append(os.Environ(), "CAREER_OPS_TRACKER="+tracker, "CAREER_OPS_ROOT="+root)
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("%v: %s", err, out)
				}
			}
			// The ledger is stamped with the local date at write time. Bracket
			// the writes so a run that crosses local midnight still passes.
			firstDay := time.Now().Format("2006-01-02")
			update("Applied", "sent application")
			update("Applied", "sent application")
			followups, err := os.ReadFile(filepath.Join(filepath.Dir(tracker), "follow-ups.md"))
			if err != nil {
				t.Fatal(err)
			}
			if count := strings.Count(string(followups), "next #42 "); count != 1 {
				t.Fatalf("want one pin, got %d: %s", count, followups)
			}
			update("Rejected", "")
			ledger, err := os.ReadFile(filepath.Join(filepath.Dir(tracker), "status-log.tsv"))
			if err != nil {
				t.Fatal(err)
			}
			lines := strings.Split(strings.TrimSpace(string(ledger)), "\n")
			if len(lines) != 2 {
				t.Fatalf("want exactly two transitions: %s", ledger)
			}
			source := "set-status"
			if caller == "web" {
				source = "web"
			}
			lastDay := time.Now().Format("2006-01-02")
			for i, pair := range []string{"Evaluated\tApplied", "Applied\tRejected"} {
				got := strings.TrimSpace(lines[i])
				var want []string
				for _, day := range []string{firstDay, lastDay} {
					want = append(want, "42\t"+day+"\t"+pair+"\t"+source)
				}
				if got != want[0] && got != want[1] {
					t.Fatalf("ledger row = %q, want %q", got, want[0])
				}
			}
			apps := mustParseApplications(t, root)
			if len(apps) != 1 || apps[0].Status != "Rejected" || apps[0].Notes != "original; sent application" {
				t.Fatalf("unexpected application: %+v", apps)
			}
			if entries, err := os.ReadDir(decoy); err != nil || len(entries) != 0 {
				t.Fatalf("wrote into inherited root: %v, %v", entries, err)
			}
		})
	}
}

func TestDashboardStatusReportsLifecycleFailure(t *testing.T) {
	t.Run("status-log.tsv", func(t *testing.T) {
		t.Setenv("CAREER_OPS_TRACKER", "")
		before := statusTargetHeader + strings.Replace(statusTargetRow, "| Applied |", "| Evaluated |", 1)
		root, tracker := writeTracker(t, before)
		if err := os.Mkdir(filepath.Join(filepath.Dir(tracker), "status-log.tsv"), 0o755); err != nil {
			t.Fatal(err)
		}
		err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Applied")
		if err == nil || !strings.Contains(err.Error(), "Could not write the status log") || !strings.Contains(err.Error(), "stays Evaluated") {
			t.Fatalf("missing ledger refusal: %v", err)
		}
		apps := mustParseApplications(t, root)
		if len(apps) != 1 || apps[0].Status != "Evaluated" {
			t.Fatalf("refused log must leave the tracker unchanged: %+v", apps)
		}
	})
	t.Run("follow-ups.md", func(t *testing.T) {
		t.Setenv("CAREER_OPS_TRACKER", "")
		before := statusTargetHeader + strings.Replace(statusTargetRow, "| Applied |", "| Evaluated |", 1)
		root, tracker := writeTracker(t, before)
		if err := os.Mkdir(filepath.Join(filepath.Dir(tracker), "follow-ups.md"), 0o755); err != nil {
			t.Fatal(err)
		}
		err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Applied")
		if err == nil || !strings.Contains(err.Error(), "status saved, but") {
			t.Fatalf("missing partial success warning: %v", err)
		}
		apps := mustParseApplications(t, root)
		if len(apps) != 1 || apps[0].Status != "Applied" {
			t.Fatalf("saved status must stay visible: %+v", apps)
		}
	})
}

func TestDashboardStatusRetriesAfterTheLedgerCanBeWritten(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	before := statusTargetHeader + strings.Replace(statusTargetRow, "| Applied |", "| Evaluated |", 1)
	root, tracker := writeTracker(t, before)
	logPath := filepath.Join(filepath.Dir(tracker), "status-log.tsv")
	if err := os.Mkdir(logPath, 0o755); err != nil {
		t.Fatal(err)
	}
	err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Applied")
	if err == nil || !strings.Contains(err.Error(), "stays Evaluated") {
		t.Fatalf("blocked ledger must refuse the change: %v", err)
	}
	if err := os.Remove(logPath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(logPath, []byte("42\t2026-09-01\t-\tEvaluated\timport\t\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Applied"); err != nil {
		t.Fatalf("retry after the ledger exists should record the transition: %v", err)
	}
	ledger, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Count(string(ledger), "\tEvaluated\tApplied\tset-status\t"); got != 1 {
		t.Fatalf("want one Applied transition, got %d: %s", got, ledger)
	}
	if strings.Contains(string(ledger), "\tcorrection\t") {
		t.Fatalf("a rolled-back change is not a ledger repair: %s", ledger)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7", Status: "Applied"}, "Applied"); err != nil {
		t.Fatal(err)
	}
	ledgerAgain, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(ledgerAgain) != string(ledger) {
		t.Fatalf("repeat Applied appends another row:\nfirst: %s\nretry: %s", ledger, ledgerAgain)
	}
}

func TestDashboardStatusRepeatsTheLedgerRefusal(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	before := statusTargetHeader + strings.Replace(statusTargetRow, "| Applied |", "| Evaluated |", 1)
	root, tracker := writeTracker(t, before)
	logPath := filepath.Join(filepath.Dir(tracker), "status-log.tsv")
	if err := os.Mkdir(logPath, 0o755); err != nil {
		t.Fatal(err)
	}
	first := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Applied")
	if first == nil || !strings.Contains(first.Error(), "stays Evaluated") {
		t.Fatalf("blocked ledger must refuse the change: %v", first)
	}
	// Status is what the picker displayed, and the first attempt was rolled
	// back, so the row the retry sees is still Evaluated. Saying Applied here
	// would describe a row the tracker does not have, and --expect-status now
	// refuses that before the ledger refusal this test is about.
	second := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7", Status: "Evaluated"}, "Applied")
	if second == nil || !strings.Contains(second.Error(), "stays Evaluated") || strings.Contains(second.Error(), "status-log repair failed") {
		t.Fatalf("second attempt must refuse the same way: %v", second)
	}
	apps := mustParseApplications(t, root)
	if len(apps) != 1 || apps[0].Status != "Evaluated" {
		t.Fatalf("refused log must leave the tracker unchanged: %+v", apps)
	}
}

func TestDashboardStatusRepairsMissingAppliedFollowup(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	before := statusTargetHeader + strings.Replace(statusTargetRow, "| Applied |", "| Evaluated |", 1)
	root, tracker := writeTracker(t, before)
	followupsPath := filepath.Join(filepath.Dir(tracker), "follow-ups.md")
	if err := os.Mkdir(followupsPath, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Applied"); err == nil {
		t.Fatal("initial partial save must report the missing follow-up")
	}
	if err := os.Remove(followupsPath); err != nil {
		t.Fatal(err)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7", Status: "Applied"}, "Applied"); err != nil {
		t.Fatalf("same-status retry should repair the follow-up: %v", err)
	}
	followups, err := os.ReadFile(followupsPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(followups), "next #42 ") != 1 {
		t.Fatalf("want one repaired follow-up pin: %s", followups)
	}
}

func TestDashboardStatusReportsBusyTracker(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	t.Setenv("CAREER_OPS_TRACKER_LOCK", "")
	t.Setenv("CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS", "30")
	t.Setenv("CAREER_OPS_TRACKER_LOCK_RETRY_MS", "5")
	before := statusTargetHeader + statusTargetRow
	root, tracker := writeTracker(t, before)
	lock := holdNodeTrackerLock(t, tracker)
	defer lock.release()
	err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Interview")
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "lock") {
		t.Fatalf("missing lock failure: %v", err)
	}
	assertStatusTargetBytes(t, tracker, before)
}

// The tracker is a link whose text goes through a linked folder and up again.
// A command that starts from the link and the dashboard, which starts from the
// resolved file, must take one lock. The lock name is a hash of the path, so
// path-resolver.mjs has to resolve the link to the path EvalSymlinks gives.
func TestDashboardAndCommandsShareTheLockBehindAFolderLink(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows drops .. as text when it opens a link")
	}
	t.Setenv("CAREER_OPS_TRACKER", "")
	t.Setenv("CAREER_OPS_TRACKER_LOCK", "")
	t.Setenv("CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS", "30")
	t.Setenv("CAREER_OPS_TRACKER_LOCK_RETRY_MS", "5")
	before := statusTargetHeader + statusTargetRow
	base := t.TempDir()
	root := filepath.Join(base, "ws")
	opened := filepath.Join(base, "physical", "data", "applications.md")
	writeStatusTarget(t, opened, before)
	for _, dir := range []string{filepath.Join(root, "data"), filepath.Join(base, "physical", "inner")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(root, "data", "applications.md")
	for name, target := range map[string]string{
		filepath.Join(base, "bridge"): "physical/inner",
		link:                          "../../bridge/../data/applications.md",
	} {
		if err := os.Symlink(target, name); err != nil {
			t.Fatal(err)
		}
	}
	// The file the text of the link names. Nothing may use it.
	other := filepath.Join(base, "data", "applications.md")
	writeStatusTarget(t, other, before)

	lock := holdNodeTrackerLock(t, link)
	defer lock.release()
	err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Interview")
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "lock") {
		t.Fatalf("the dashboard did not wait for the lock a command holds: %v", err)
	}
	assertStatusTargetBytes(t, opened, before)
	if err := lock.release(); err != nil {
		t.Fatal(err)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Interview"); err != nil {
		t.Fatal(err)
	}
	assertStatusTargetBytes(t, opened, strings.Replace(before, "| Applied |", "| Interview |", 1))
	assertStatusTargetBytes(t, other, before)
}

func TestDashboardStatusRequiresNode(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	before := statusTargetHeader + statusTargetRow
	root, tracker := writeTracker(t, before)
	t.Setenv("PATH", t.TempDir())
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Interview"); err == nil {
		t.Fatal("missing node must fail")
	}
	assertStatusTargetBytes(t, tracker, before)
}

func TestDashboardStatusRejectsInvalidWriterResults(t *testing.T) {
	for _, body := range []string{"console.log('not json')", "console.log('{}')", "console.log(JSON.stringify({changed:true,newStatus:'Interview'})); process.exit(1)", "console.log(JSON.stringify({error:'writer refused'}))"} {
		t.Run(body, func(t *testing.T) {
			root := t.TempDir()
			writeStatusTarget(t, filepath.Join(root, "path-resolver.mjs"), "")
			writeStatusTarget(t, filepath.Join(root, "set-status.mjs"), body)
			cwd, err := os.Getwd()
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Chdir(root); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := os.Chdir(cwd); err != nil {
					t.Error(err)
				}
			})
			if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Interview"); err == nil {
				t.Fatal("invalid writer result must not report success")
			}
		})
	}
}

func TestDashboardStatusPreservesFlagLikeNotes(t *testing.T) {
	for _, note := range []string{"--dry-run", "--help", "-- recruiter called"} {
		t.Run(note, func(t *testing.T) {
			t.Setenv("CAREER_OPS_TRACKER", "")
			root, _ := writeTracker(t, statusTargetHeader+statusTargetRow)
			if err := UpdateApplicationStatusAndNotes(root, model.CareerApplication{ReportNumber: "7"}, "Interview", note); err != nil {
				t.Fatal(err)
			}
			apps := mustParseApplications(t, root)
			if len(apps) != 1 || apps[0].Status != "Interview" || apps[0].Notes != "original; "+note {
				t.Fatalf("note became a CLI flag: %+v", apps)
			}
		})
	}
}

func TestDashboardStatusDoesNotExecuteDataOnlyScripts(t *testing.T) {
	for _, location := range []string{"cwd", "data-root"} {
		t.Run(location, func(t *testing.T) {
			root, cwd := t.TempDir(), t.TempDir()
			if location == "cwd" {
				cwd = root
			}
			writeStatusTarget(t, filepath.Join(root, "set-status.mjs"), "throw new Error('untrusted script ran')")
			previous, err := os.Getwd()
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Chdir(cwd); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := os.Chdir(previous); err != nil {
					t.Error(err)
				}
			})
			err = UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Interview")
			if err == nil || !strings.Contains(err.Error(), "need set-status.mjs in the career-ops checkout") {
				t.Fatalf("data-only script must not run: %v", err)
			}
		})
	}
}

func TestDashboardStatusRoutineAppliedSaveDoesNotRepair(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER", "")
	root, tracker := writeTracker(t, statusTargetHeader+statusTargetRow)
	logPath := filepath.Join(filepath.Dir(tracker), "status-log.tsv")
	if err := os.WriteFile(logPath, []byte("42\t2026-08-01\t-\tEvaluated\timport\t\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7", Status: "Applied"}, "Applied"); err != nil {
		t.Fatal(err)
	}
	ledger, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(ledger), "correction") {
		t.Fatalf("routine Applied save must not append a correction: %s", ledger)
	}
}

// The dashboard kills set-status after 30s from inside Bubble Tea's Update, and
// a move into Interview may start a JD archive that takes longer. The writer
// must ask set-status not to wait for it.
func TestDashboardStatusDetachesJDArchive(t *testing.T) {
	root := t.TempDir()
	argvFile := filepath.Join(root, "argv.json")
	writeStatusTarget(t, filepath.Join(root, "path-resolver.mjs"), "")
	writeStatusTarget(t, filepath.Join(root, "set-status.mjs"),
		"import { writeFileSync } from 'node:fs';\n"+
			"writeFileSync(process.env.ARGV_FILE, JSON.stringify(process.argv.slice(2)));\n"+
			"console.log(JSON.stringify({changed:true,newStatus:'Interview'}))")
	t.Setenv("ARGV_FILE", argvFile)
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(root); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(cwd); err != nil {
			t.Error(err)
		}
	})
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "7"}, "Interview"); err != nil {
		t.Fatal(err)
	}
	argv, err := os.ReadFile(argvFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(argv), `"--detach-jd-archive"`) {
		t.Fatalf("status writer must pass --detach-jd-archive, got %s", argv)
	}
}
