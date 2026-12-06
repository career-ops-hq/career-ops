package data

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const trackerLockPrefix = "career-ops-merge-tracker-"

type trackerLockOptions struct {
	timeout time.Duration
	retry   time.Duration
	stale   time.Duration
}

type trackerLockOwner struct {
	PID       int    `json:"pid"`
	Token     string `json:"token"`
	StartedAt string `json:"started_at"`
	Tracker   string `json:"tracker"`
}

type trackerLock struct {
	dir           string
	token         string
	removeAll     func(string) error
	mu            sync.Mutex
	ownerVerified bool
	verifiedDir   fs.FileInfo
	released      bool
}

// Seams for tests: the stamping and confirmation steps go through these.
var (
	writeOwner       = writeTrackerLockOwnerExclusive
	confirmStat      = os.Stat
	confirmReadOwner = readTrackerLockOwner
	abandonedTokens  sync.Map // tokens of stamps this process gave up on: recoverable, never deleted by pathname
)

// markTrackerLockAbandoned records that this process stopped waiting on a stamp it
// wrote. Its PID is alive, so without this the stamp would read as a live holder
// and block every later acquirer in this process until it exits. Recovery, not
// deletion by pathname, is what clears it: a pathname delete after a failed
// confirmation can hit a replacement directory.
func markTrackerLockAbandoned(token string) { abandonedTokens.Store(token, struct{}{}) }

func trackerLockTokenAbandoned(token string) bool {
	if token == "" {
		return false
	}
	_, ok := abandonedTokens.Load(token)
	return ok
}

type processStatus uint8

const (
	processUnknown processStatus = iota
	processDead
	processAlive
)

func envMilliseconds(name string, fallback time.Duration) time.Duration {
	value, err := strconv.Atoi(os.Getenv(name))
	if err != nil || value <= 0 {
		return fallback
	}
	return time.Duration(value) * time.Millisecond
}

func defaultTrackerLockOptions() trackerLockOptions {
	return trackerLockOptions{
		timeout: envMilliseconds("CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS", 60*time.Second),
		retry:   envMilliseconds("CAREER_OPS_TRACKER_LOCK_RETRY_MS", 75*time.Millisecond),
		stale:   envMilliseconds("CAREER_OPS_TRACKER_LOCK_STALE_MS", 10*time.Minute),
	}
}

func canonicalPath(path string) (string, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	if canonical, err := filepath.EvalSymlinks(absolute); err == nil {
		return canonical, nil
	}
	return filepath.Clean(absolute), nil
}

func pathWithin(path, parent string) bool {
	relative, err := filepath.Rel(parent, path)
	if err != nil {
		return false
	}
	return relative == "." || (relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) && !filepath.IsAbs(relative))
}

// trackerLockDirFor mirrors tracker-utils.mjs exactly so Go and Node writers
// contend on the same lock directory for the same canonical tracker path.
func trackerLockDirFor(trackerPath string) (string, error) {
	canonicalTracker, err := canonicalPath(trackerPath)
	if err != nil {
		return "", err
	}
	canonicalTemp, err := canonicalPath(os.TempDir())
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(canonicalTracker))
	fallback := filepath.Join(canonicalTemp, fmt.Sprintf("%s%x.lock", trackerLockPrefix, sum[:8]))

	override := os.Getenv("CAREER_OPS_TRACKER_LOCK")
	if override == "" || !filepath.IsAbs(override) {
		return fallback, nil
	}
	candidate := filepath.Clean(override)
	canonicalParent, err := canonicalPath(filepath.Dir(candidate))
	if err != nil || !pathWithin(canonicalParent, canonicalTemp) || !strings.HasPrefix(filepath.Base(candidate), trackerLockPrefix) {
		return fallback, nil
	}
	return candidate, nil
}

func randomLockToken() (string, error) {
	bytes := make([]byte, 16)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes), nil
}

func readTrackerLockOwner(lockDir string) (trackerLockOwner, error) {
	content, err := os.ReadFile(filepath.Join(lockDir, "owner.json"))
	if err != nil {
		return trackerLockOwner{}, err
	}
	var owner trackerLockOwner
	if err := json.Unmarshal(content, &owner); err != nil {
		return trackerLockOwner{}, err
	}
	return owner, nil
}

type recoverVerdict uint8

const (
	recoverLive recoverVerdict = iota
	recoverStale
	recoverVanished
)

func isMkdirContention(err error) bool {
	return errors.Is(err, fs.ErrExist) || errors.Is(err, fs.ErrPermission)
}

func jitteredRetry(retry, remaining time.Duration) time.Duration {
	if remaining <= 0 || retry <= 0 {
		return 0
	}
	wait := retry
	var buf [2]byte
	if _, err := rand.Read(buf[:]); err == nil {
		factor := 0.5 + float64(uint16(buf[0])<<8|uint16(buf[1]))/65536.0
		wait = time.Duration(float64(retry) * factor)
	}
	if wait > remaining {
		wait = remaining
	}
	return wait
}

// readTrackerLockOwnerStatus distinguishes true stamp absence/corruption (where
// falling back to directory age + ownerless grace is safe) from transient read
// or sharing errors while another holder owns the lock directory.
func readTrackerLockOwnerStatus(lockDir string) (trackerLockOwner, bool) {
	content, err := os.ReadFile(filepath.Join(lockDir, "owner.json"))
	if err == nil {
		var owner trackerLockOwner
		if unmarshalErr := json.Unmarshal(content, &owner); unmarshalErr != nil {
			return trackerLockOwner{}, true
		}
		return owner, true
	}
	if errors.Is(err, fs.ErrNotExist) {
		return trackerLockOwner{}, true
	}
	if info, statErr := os.Stat(lockDir); statErr == nil && !info.IsDir() {
		return trackerLockOwner{}, true
	}
	return trackerLockOwner{}, false
}

// trackerLockRecoveryVerdict mirrors lib/dir-lock.mjs#lockRecoveryVerdict:
// only recoverStale licenses os.RemoveAll; recoverVanished (ENOENT) and
// recoverLive (active PID, unreadable metadata, or transient stat errors such as
// Windows EPERM/EBUSY) never license deleting whatever is now at the path.
func trackerLockRecoveryVerdict(lockDir string, stale time.Duration) (recoverVerdict, fs.FileInfo) {
	judged, err := os.Stat(lockDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return recoverVanished, nil
		}
		return recoverLive, nil
	}
	owner, inspected := readTrackerLockOwnerStatus(lockDir)
	if !inspected {
		return recoverLive, nil
	}
	if trackerLockTokenAbandoned(owner.Token) {
		return recoverStale, judged
	}
	if owner.PID > 0 {
		switch getProcessStatus(owner.PID) {
		case processDead:
			return recoverStale, judged
		case processAlive:
			return recoverLive, nil
		}
	}
	grace := envMilliseconds("CAREER_OPS_OWNERLESS_GRACE_MS", time.Second)
	if stale > grace {
		grace = stale
	}
	if time.Since(judged.ModTime()) > grace {
		return recoverStale, judged
	}
	return recoverLive, nil
}

func removeStaleDirVerified(dir string, judged fs.FileInfo) bool {
	if judged == nil {
		return false
	}
	current, err := os.Stat(dir)
	if err != nil || !sameDirectoryAsJudged(judged, current) {
		return false
	}
	return os.RemoveAll(dir) == nil
}

// sameDirectoryAsJudged reports whether current is still the directory that was
// judged stale. os.SameFile alone is not enough: NTFS can hand a deleted
// directory's file index to the directory created next, so a replacement lock
// can look identical. A stale directory is by definition not being written, so
// an unchanged modification time is also required: a replacement (or any
// directory touched since it was judged) is left alone.
func sameDirectoryAsJudged(judged, current fs.FileInfo) bool {
	return os.SameFile(judged, current) && judged.ModTime().Equal(current.ModTime())
}

func writeTrackerLockOwnerExclusive(ownerPath string, content []byte) error {
	file, err := os.OpenFile(ownerPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	_, writeErr := file.Write(content)
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	return closeErr
}

func acquireTrackerLock(trackerPath string, options trackerLockOptions) (*trackerLock, error) {
	if options.timeout <= 0 || options.retry <= 0 || options.stale <= 0 {
		defaults := defaultTrackerLockOptions()
		if options.timeout <= 0 {
			options.timeout = defaults.timeout
		}
		if options.retry <= 0 {
			options.retry = defaults.retry
		}
		if options.stale <= 0 {
			options.stale = defaults.stale
		}
	}

	canonicalTracker, err := canonicalPath(trackerPath)
	if err != nil {
		return nil, err
	}
	lockDir, err := trackerLockDirFor(canonicalTracker)
	if err != nil {
		return nil, err
	}
	recoverGuard := lockDir + ".recover"
	token, err := randomLockToken()
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(options.timeout)
	var lastContentionErr error

	for time.Until(deadline) > 0 {
		err := os.Mkdir(lockDir, 0o755)
		if err == nil {
			createdInfo, statErr := os.Stat(lockDir)
			if statErr != nil {
				if errors.Is(statErr, fs.ErrNotExist) || isMkdirContention(statErr) {
					lastContentionErr = statErr
					if wait := jitteredRetry(options.retry, time.Until(deadline)); wait > 0 {
						time.Sleep(wait)
					}
					continue
				}
				return nil, statErr
			}

			owner := trackerLockOwner{
				PID:       os.Getpid(),
				Token:     token,
				StartedAt: time.Now().UTC().Format(time.RFC3339Nano),
				Tracker:   canonicalTracker,
			}
			content, marshalErr := json.MarshalIndent(owner, "", "  ")
			if marshalErr != nil {
				if cur, curErr := os.Stat(lockDir); curErr == nil && os.SameFile(createdInfo, cur) {
					_ = os.RemoveAll(lockDir)
				}
				return nil, marshalErr
			}

			writeErr := writeOwner(filepath.Join(lockDir, "owner.json"), content)
			if writeErr != nil {
				// Lost race: lockDir was reclaimed/replaced between Mkdir and stamping.
				// Never call RemoveAll(lockDir) here — it could delete the new holder's live lock.
				if errors.Is(writeErr, fs.ErrNotExist) || errors.Is(writeErr, fs.ErrExist) || isMkdirContention(writeErr) {
					lastContentionErr = writeErr
					if wait := jitteredRetry(options.retry, time.Until(deadline)); wait > 0 {
						time.Sleep(wait)
					}
					continue
				}
				if cur, curErr := os.Stat(lockDir); curErr == nil && os.SameFile(createdInfo, cur) {
					_ = os.RemoveAll(lockDir)
				}
				return nil, writeErr
			}

			// Confirm the stamp in place. A transient stat or read error is retried
			// here: restarting acquisition would leave this process's own live stamp
			// behind to block every later attempt. A directory that is gone, replaced
			// or stamped by someone else is a lost race, and nothing of ours is left
			// to clean up. Nothing here deletes lockDir by pathname.
			var confirmInfo fs.FileInfo
			lost := false
			var confirmErr error
			for {
				info, statErr := confirmStat(lockDir)
				if statErr == nil {
					confirmed, readErr := confirmReadOwner(lockDir)
					if readErr == nil {
						if confirmed.Token == token {
							if os.SameFile(createdInfo, info) {
								confirmInfo = info
								break
							}
							// Our O_CREATE|O_EXCL stamp landed in a replacement directory created
							// between Mkdir and stamping; re-verify stability and claim it rather
							// than leaving our own live-PID token in lockDir to block future attempts.
							afterInfo, afterErr := confirmStat(lockDir)
							if afterErr == nil && os.SameFile(info, afterInfo) {
								confirmInfo = afterInfo
								break
							}
							if errors.Is(afterErr, fs.ErrNotExist) {
								lost, lastContentionErr = true, afterErr
								break
							}
							if afterErr != nil {
								confirmErr = afterErr
							} else {
								confirmErr = errors.New("tracker lock directory changed during confirmation")
							}
						} else {
							lost, lastContentionErr = true, errors.New("tracker lock stamp belongs to another holder")
							break
						}
					} else if errors.Is(readErr, fs.ErrNotExist) {
						lost, lastContentionErr = true, readErr
						break
					} else {
						confirmErr = readErr
					}
				} else if errors.Is(statErr, fs.ErrNotExist) {
					lost, lastContentionErr = true, statErr
					break
				} else {
					confirmErr = statErr
				}
				wait := jitteredRetry(options.retry, time.Until(deadline))
				if wait <= 0 {
					markTrackerLockAbandoned(token)
					return nil, fmt.Errorf("confirm tracker lock at %s: %w", lockDir, confirmErr)
				}
				time.Sleep(wait)
			}
			if lost {
				if wait := jitteredRetry(options.retry, time.Until(deadline)); wait > 0 {
					time.Sleep(wait)
				}
				continue
			}

			return &trackerLock{
				dir:           lockDir,
				token:         token,
				ownerVerified: true,
				verifiedDir:   confirmInfo,
			}, nil
		}
		if !isMkdirContention(err) {
			return nil, err
		}
		lastContentionErr = err

		guardAcquired := false
		guardErr := os.Mkdir(recoverGuard, 0o755)
		if guardErr == nil {
			guardAcquired = true
		} else if !isMkdirContention(guardErr) {
			return nil, guardErr
		} else {
			lastContentionErr = guardErr
			if errors.Is(guardErr, fs.ErrExist) {
				if verdict, judgedGuard := trackerLockRecoveryVerdict(recoverGuard, options.stale); verdict == recoverStale {
					_ = removeStaleDirVerified(recoverGuard, judgedGuard)
				}
			}
		}

		if guardAcquired {
			verdict, judgedLock := trackerLockRecoveryVerdict(lockDir, options.stale)
			reclaimed := verdict == recoverStale && removeStaleDirVerified(lockDir, judgedLock)
			_ = os.RemoveAll(recoverGuard)
			if reclaimed {
				continue
			}
		}

		if wait := jitteredRetry(options.retry, time.Until(deadline)); wait > 0 {
			time.Sleep(wait)
		}
	}

	if lastContentionErr != nil && !errors.Is(lastContentionErr, fs.ErrExist) {
		return nil, fmt.Errorf("timed out waiting for tracker lock at %s: %w", lockDir, lastContentionErr)
	}
	return nil, fmt.Errorf("timed out waiting for tracker lock at %s", lockDir)
}

func (lock *trackerLock) release() error {
	if lock == nil {
		return nil
	}
	lock.mu.Lock()
	defer lock.mu.Unlock()
	if lock.released {
		return nil
	}
	if lock.ownerVerified {
		currentDir, err := os.Stat(lock.dir)
		if errors.Is(err, fs.ErrNotExist) {
			lock.released = true
			return nil
		}
		if err != nil {
			return fmt.Errorf("stat tracker lock: %w", err)
		}
		if lock.verifiedDir == nil || !os.SameFile(lock.verifiedDir, currentDir) {
			lock.released = true
			return nil
		}
		owner, ownerErr := readTrackerLockOwner(lock.dir)
		if ownerErr == nil && owner.Token != lock.token {
			lock.released = true
			return nil
		}
		if ownerErr != nil && !errors.Is(ownerErr, fs.ErrNotExist) {
			return fmt.Errorf("read tracker lock owner: %w", ownerErr)
		}
	} else {
		beforeRead, err := os.Stat(lock.dir)
		if errors.Is(err, fs.ErrNotExist) {
			lock.released = true
			return nil
		}
		if err != nil {
			return fmt.Errorf("stat tracker lock: %w", err)
		}
		owner, err := readTrackerLockOwner(lock.dir)
		if err != nil {
			return fmt.Errorf("read tracker lock owner: %w", err)
		}
		if owner.Token != lock.token {
			lock.released = true
			return nil
		}
		afterRead, err := os.Stat(lock.dir)
		if errors.Is(err, fs.ErrNotExist) {
			lock.released = true
			return nil
		}
		if err != nil {
			return fmt.Errorf("stat tracker lock: %w", err)
		}
		if !os.SameFile(beforeRead, afterRead) {
			lock.released = true
			return nil
		}
		lock.ownerVerified = true
		lock.verifiedDir = afterRead
	}
	removeAll := lock.removeAll
	if removeAll == nil {
		removeAll = os.RemoveAll
	}
	if err := removeAll(lock.dir); err != nil {
		return fmt.Errorf("remove tracker lock: %w", err)
	}
	lock.released = true
	return nil
}

func writeFileAtomic(filePath string, content []byte) error {
	dir := filepath.Dir(filePath)
	temp, err := os.CreateTemp(dir, "."+filepath.Base(filePath)+".*.tmp")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)

	mode := os.FileMode(0o644)
	if info, statErr := os.Stat(filePath); statErr == nil {
		mode = info.Mode().Perm()
	}
	if err := temp.Chmod(mode); err != nil {
		temp.Close()
		return err
	}
	if _, err := temp.Write(content); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return replaceFileAtomic(tempPath, filePath)
}
