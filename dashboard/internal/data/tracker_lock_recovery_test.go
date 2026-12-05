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
