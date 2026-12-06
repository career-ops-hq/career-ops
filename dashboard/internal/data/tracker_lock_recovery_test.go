package data

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestTrackerLockRecoveryVerdictDistinguishesVanishedFromStale(t *testing.T) {
	t.Setenv("CAREER_OPS_OWNERLESS_GRACE_MS", "20")
	missing := filepath.Join(t.TempDir(), "missing.lock")

	verdict, info := trackerLockRecoveryVerdict(missing, time.Millisecond)
	if verdict != recoverVanished || info != nil {
		t.Fatalf("missing lock verdict = (%v, %v), want (recoverVanished, nil)", verdict, info)
	}
}

func TestTrackerLockRemoveStaleDirVerifiedRejectsReplacedDirectory(t *testing.T) {
	root := t.TempDir()
	lockDir := filepath.Join(root, "tracker.lock")
	if err := os.Mkdir(lockDir, 0o755); err != nil {
		t.Fatalf("create original lock dir: %v", err)
	}
	judged, err := os.Stat(lockDir)
	if err != nil {
		t.Fatalf("stat original lock dir: %v", err)
	}

	// Replace the directory at the same path to simulate another acquirer winning
	// between judgment and RemoveAll.
	if err := os.RemoveAll(lockDir); err != nil {
		t.Fatalf("remove original lock dir: %v", err)
	}
	// Allocate an intervening directory so POSIX filesystems don't immediately
	// recycle the freed inode onto the replacement lock directory.
	if err := os.Mkdir(filepath.Join(root, "bump"), 0o755); err != nil {
		t.Fatalf("create bump dir: %v", err)
	}
	time.Sleep(25 * time.Millisecond)
	if err := os.Mkdir(lockDir, 0o755); err != nil {
		t.Fatalf("create replacement lock dir: %v", err)
	}
	replacement := trackerLockOwner{PID: os.Getpid(), Token: "live-replacement"}
	writeTrackerLockOwnerForTest(t, lockDir, replacement)

	if removed := removeStaleDirVerified(lockDir, judged); removed {
		t.Fatal("removeStaleDirVerified deleted a replacement directory with a different identity")
	}
	current, err := readTrackerLockOwner(lockDir)
	if err != nil || current.Token != replacement.Token {
		t.Fatalf("replacement owner compromised: owner=%+v err=%v", current, err)
	}
}

func TestWriteTrackerLockOwnerExclusiveRefusesOverwrite(t *testing.T) {
	lockDir := filepath.Join(t.TempDir(), "tracker.lock")
	if err := os.Mkdir(lockDir, 0o755); err != nil {
		t.Fatalf("create lock dir: %v", err)
	}
	peer := trackerLockOwner{PID: os.Getpid(), Token: "peer-token"}
	writeTrackerLockOwnerForTest(t, lockDir, peer)

	err := writeTrackerLockOwnerExclusive(filepath.Join(lockDir, "owner.json"), []byte(`{"token":"attacker"}`))
	if !errors.Is(err, fs.ErrExist) {
		t.Fatalf("writeTrackerLockOwnerExclusive err = %v, want fs.ErrExist", err)
	}
	current, readErr := readTrackerLockOwner(lockDir)
	if readErr != nil || current.Token != peer.Token {
		t.Fatalf("existing peer owner overwritten: current=%+v err=%v", current, readErr)
	}
}

func TestAcquireTrackerLockHonorsOwnerlessGraceFloor(t *testing.T) {
	t.Setenv("CAREER_OPS_TRACKER_LOCK", "")
	t.Setenv("CAREER_OPS_OWNERLESS_GRACE_MS", "")
	_, trackerPath := writeTracker(t, insertedColumnTracker)
	lockDir, err := trackerLockDirFor(trackerPath)
	if err != nil {
		t.Fatalf("trackerLockDirFor: %v", err)
	}
	if err := os.Mkdir(lockDir, 0o755); err != nil {
		t.Fatalf("create ownerless lock dir: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(lockDir) })

	// Aggressive caller stale=2ms must still respect the 1s ownerless grace floor
	// so it never deletes an in-flight acquirer's lock between Mkdir and stamping.
	_, err = acquireTrackerLock(trackerPath, trackerLockOptions{
		timeout: 80 * time.Millisecond,
		retry:   10 * time.Millisecond,
		stale:   2 * time.Millisecond,
	})
	if err == nil {
		t.Fatal("waiter broke an active ownerless lock below the 1s grace floor")
	}
	if _, statErr := os.Stat(lockDir); statErr != nil {
		t.Fatalf("ownerless lock dir was deleted inside grace floor: %v", statErr)
	}
}

func TestTrackerLockRecoveryVerdictTreatsUnreadableStampAsLive(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("chmod 0000 on owner.json does not block reads on Windows or as root")
	}
	t.Setenv("CAREER_OPS_OWNERLESS_GRACE_MS", "5")
	lockDir := filepath.Join(t.TempDir(), "unreadable.lock")
	if err := os.Mkdir(lockDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	ownerPath := filepath.Join(lockDir, "owner.json")
	if err := os.WriteFile(ownerPath, []byte(`{"pid":999999,"token":"live"}`), 0o000); err != nil {
		t.Fatalf("write owner.json: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(ownerPath, 0o644) })
	time.Sleep(15 * time.Millisecond)

	if verdict, _ := trackerLockRecoveryVerdict(lockDir, 5*time.Millisecond); verdict != recoverLive {
		t.Fatalf("unreadable owner.json verdict = %v, want recoverLive", verdict)
	}
}

func withConfirmHooks(t *testing.T, stat func(string) (os.FileInfo, error), read func(string) (trackerLockOwner, error)) {
	t.Helper()
	origStat, origRead := confirmStat, confirmReadOwner
	if stat != nil {
		confirmStat = stat
	}
	if read != nil {
		confirmReadOwner = read
	}
	t.Cleanup(func() { confirmStat, confirmReadOwner = origStat, origRead })
}

func newLockTestPaths(t *testing.T) (string, string) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("CAREER_OPS_TRACKER_LOCK", "")
	tracker := filepath.Join(root, "applications.md")
	if err := os.WriteFile(tracker, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	lockDir, err := trackerLockDirFor(tracker)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(lockDir); _ = os.RemoveAll(lockDir + ".recover") })
	return tracker, lockDir
}

func TestAcquireTrackerLockRetriesTransientConfirmationInPlace(t *testing.T) {
	tracker, lockDir := newLockTestPaths(t)
	failures := 0
	withConfirmHooks(t, func(p string) (os.FileInfo, error) {
		if failures < 2 {
			failures++
			return nil, fs.ErrPermission // transient, not "not exist"
		}
		return os.Stat(p)
	}, nil)

	lock, err := acquireTrackerLock(tracker, trackerLockOptions{timeout: 2 * time.Second, retry: 5 * time.Millisecond, stale: time.Minute})
	if err != nil {
		t.Fatalf("transient confirmation failure should be retried in place, got %v", err)
	}
	if failures != 2 {
		t.Fatalf("expected 2 transient failures consumed, got %d", failures)
	}
	if err := lock.release(); err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Stat(lockDir); !errors.Is(statErr, fs.ErrNotExist) {
		t.Fatalf("lock dir should be gone after release, stat err = %v", statErr)
	}
}

func TestAcquireTrackerLockAbandonedStampDoesNotBlockLaterAcquirers(t *testing.T) {
	tracker, _ := newLockTestPaths(t)
	withConfirmHooks(t, nil, func(string) (trackerLockOwner, error) {
		return trackerLockOwner{}, errors.New("transient read failure")
	})
	if _, err := acquireTrackerLock(tracker, trackerLockOptions{timeout: 60 * time.Millisecond, retry: 5 * time.Millisecond, stale: time.Minute}); err == nil {
		t.Fatal("persistent confirmation failure should return an error")
	}

	// Our own live PID is in the abandoned stamp; a later acquirer must still get through.
	confirmStat, confirmReadOwner = os.Stat, readTrackerLockOwner
	lock, err := acquireTrackerLock(tracker, trackerLockOptions{timeout: 2 * time.Second, retry: 5 * time.Millisecond, stale: time.Minute})
	if err != nil {
		t.Fatalf("abandoned stamp blocked the next acquirer: %v", err)
	}
	_ = lock.release()
}

func TestAcquireTrackerLockNeverDeletesReplacementAfterFailedConfirmation(t *testing.T) {
	tracker, lockDir := newLockTestPaths(t)
	replaced := false
	withConfirmHooks(t, nil, func(dir string) (trackerLockOwner, error) {
		if !replaced {
			replaced = true
			// Another holder reclaims our directory and finishes acquiring a new one
			// before our read: we see ENOENT for the stamp.
			if err := os.RemoveAll(dir); err != nil {
				t.Fatal(err)
			}
			bump, err := os.MkdirTemp(filepath.Dir(dir), "bump-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(bump) })
			if err := os.Mkdir(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			writeTrackerLockOwnerForTest(t, dir, trackerLockOwner{PID: os.Getpid(), Token: "live-replacement"})
		}
		return trackerLockOwner{}, fs.ErrNotExist
	})

	_, err := acquireTrackerLock(tracker, trackerLockOptions{timeout: 150 * time.Millisecond, retry: 5 * time.Millisecond, stale: time.Minute})
	if err == nil {
		t.Fatal("a live replacement holder must keep the lock; acquisition should time out")
	}
	owner, readErr := readTrackerLockOwner(lockDir)
	if readErr != nil || owner.Token != "live-replacement" {
		t.Fatalf("replacement holder's lock was deleted or altered: owner=%+v err=%v", owner, readErr)
	}
}

func TestAcquireTrackerLockClaimsReplacementHoldingOwnToken(t *testing.T) {
	tracker, lockDir := newLockTestPaths(t)
	origWrite := writeOwner
	t.Cleanup(func() { writeOwner = origWrite })
	replaced := false
	writeOwner = func(ownerPath string, content []byte) error {
		if !replaced && filepath.Dir(ownerPath) == lockDir {
			replaced = true
			if err := os.RemoveAll(lockDir); err != nil {
				t.Fatal(err)
			}
			bump, err := os.MkdirTemp(filepath.Dir(lockDir), "bump-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(bump) })
			if err := os.Mkdir(lockDir, 0o755); err != nil {
				t.Fatal(err)
			}
		}
		return origWrite(ownerPath, content)
	}

	lock, err := acquireTrackerLock(tracker, trackerLockOptions{timeout: 500 * time.Millisecond, retry: 5 * time.Millisecond, stale: time.Minute})
	if err != nil {
		t.Fatalf("expected replacement dir carrying our exclusive token to be claimed, got %v", err)
	}
	if err := lock.release(); err != nil {
		t.Fatalf("release failed: %v", err)
	}
	if _, statErr := os.Stat(lockDir); !errors.Is(statErr, fs.ErrNotExist) {
		t.Fatalf("lock dir still exists after release: %v", statErr)
	}
}

// os.SameFile cannot tell a deleted-and-recreated directory from the original on
// filesystems that reuse file indexes (NTFS), so a directory that changed since
// it was judged stale must be refused even when SameFile still says "same".
func TestTrackerLockRemoveStaleDirVerifiedRefusesDirectoryChangedSinceJudgment(t *testing.T) {
	lockDir := filepath.Join(t.TempDir(), "tracker.lock")
	if err := os.Mkdir(lockDir, 0o755); err != nil {
		t.Fatalf("create lock dir: %v", err)
	}
	judged, err := os.Stat(lockDir)
	if err != nil {
		t.Fatalf("stat lock dir: %v", err)
	}
	later := judged.ModTime().Add(time.Hour)
	if err := os.Chtimes(lockDir, later, later); err != nil {
		t.Fatalf("touch lock dir: %v", err)
	}
	if current, statErr := os.Stat(lockDir); statErr != nil || !os.SameFile(judged, current) {
		t.Fatalf("precondition: touched directory should keep its identity (err=%v)", statErr)
	}
	if removed := removeStaleDirVerified(lockDir, judged); removed {
		t.Fatal("removeStaleDirVerified deleted a directory that changed after it was judged stale")
	}
	if _, statErr := os.Stat(lockDir); statErr != nil {
		t.Fatalf("directory should still exist: %v", statErr)
	}

	// An untouched directory is still reclaimed.
	fresh, err := os.Stat(lockDir)
	if err != nil {
		t.Fatal(err)
	}
	if !removeStaleDirVerified(lockDir, fresh) {
		t.Fatal("unchanged stale directory should be removed")
	}
}
