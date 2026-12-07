package data

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// nodeTrackerLock is the tracker lock held by a real Node process, through
// tracker-utils.mjs: the lock set-status.mjs takes when the dashboard writes a
// status. The dashboard has no lock of its own, so a test that needs the
// tracker busy holds this one.
type nodeTrackerLock struct {
	dir   string
	cmd   *exec.Cmd
	stdin io.WriteCloser
	done  bool
}

// holdNodeTrackerLock starts a Node process that takes the tracker lock for
// trackerPath and keeps it until release closes its stdin.
func holdNodeTrackerLock(t *testing.T, trackerPath string) *nodeTrackerLock {
	t.Helper()
	utils, err := CheckoutScriptPath("tracker-utils.mjs")
	if err != nil {
		t.Fatalf("locate tracker-utils.mjs: %v", err)
	}
	const script = `import('./tracker-utils.mjs').then(async (m) => {
  const tracker = m.canonicalizeTrackerPath(process.argv[1]);
  const lockDir = m.trackerLockDirFor(tracker);
  const lock = await m.acquireTrackerLock(lockDir, { tracker, timeoutMs: 5000, retryMs: 10 });
  process.stdout.write(lockDir + '\n');
  process.stdin.on('end', () => { lock.release(); process.exit(0); });
  process.stdin.resume();
}).catch((err) => { console.error(err); process.exit(1); });`
	cmd := exec.Command("node", "-e", script, trackerPath)
	cmd.Dir = filepath.Dir(utils)
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start node lock holder: %v", err)
	}
	lock := &nodeTrackerLock{cmd: cmd, stdin: stdin}
	t.Cleanup(func() {
		if !lock.done {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil {
		t.Fatalf("node lock holder did not report its lock: %v", err)
	}
	lock.dir = strings.TrimSpace(line)
	return lock
}

// release lets the holder go and waits for it to remove the lock and exit.
func (lock *nodeTrackerLock) release() error {
	if lock.done {
		return nil
	}
	lock.done = true
	if err := lock.stdin.Close(); err != nil {
		return err
	}
	return lock.cmd.Wait()
}

// readNodeTrackerLockOwner reads the owner.json stamp tracker-utils.mjs writes.
func readNodeTrackerLockOwner(lockDir string) (pid int, token, startedAt string, err error) {
	content, err := os.ReadFile(filepath.Join(lockDir, "owner.json"))
	if err != nil {
		return 0, "", "", err
	}
	var owner struct {
		PID       int    `json:"pid"`
		Token     string `json:"token"`
		StartedAt string `json:"started_at"`
	}
	if err := json.Unmarshal(content, &owner); err != nil {
		return 0, "", "", err
	}
	return owner.PID, owner.Token, owner.StartedAt, nil
}
