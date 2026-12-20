// Package nilsson reads what the board shows besides GitHub: lille-gubben's
// JSON (its judgement), a merge train's status.json and herdr's tabs and agents.
package nilsson

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// Version is the nilsson JSON schema version this build reads.
const Version = 1

// Doc is the board's curated layer, written by lille-gubben alone: only what it
// knows. Everything else on the board (tabs, PRs, train, triage) is read live.
// Schema: README.md.
type Doc struct {
	Version   int       `json:"version"`
	Repo      string    `json:"repo"`
	UpdatedAt time.Time `json:"updated_at"`
	MergeMode struct {
		Mode  string `json:"mode"`
		SetAt string `json:"set_at"`
	} `json:"merge_mode"`
	Waiting []Waiting `json:"waiting"`
	// Upcoming is what will wait on the user but cannot be acted on yet.
	Upcoming []Upcoming `json:"upcoming"`
	Kids     []Kid      `json:"kids"`
	Plan     []Plan     `json:"plan"`
	// Owners names who holds an open PR no kid lists (a worker, "merge train",
	// lille-gubben), by PR number.
	Owners map[int]string `json:"owners,omitempty"`
}

// Waiting is one item waiting on the user, with the tab where it is acted on.
// The list is in priority order: the first is the one herr-nilsson puts to the
// user now.
type Waiting struct {
	PR       int       `json:"pr,omitempty"`      // the PR it holds, if any
	Machine  string    `json:"machine,omitempty"` // herdr machine label; "" = this machine
	Tab      string    `json:"tab"`               // tab label, without herdr's "[N] " prefix
	What     string    `json:"what"`
	Unblocks string    `json:"unblocks"`
	Since    time.Time `json:"since"`
	Mail     string    `json:"mail,omitempty"` // the mail that raised it (sender, date, subject), so a stale row is traceable
}

// Kid is one herdr agent session working in the repo: an implementation
// session lille-gubben started for a spec, a spec session herr-nilsson started
// for a grilling, or one lille-gubben adopted. A session's own ticket subagents
// are its business and not on the board.
type Kid struct {
	Name    string `json:"name"`              // herdr agent name
	Role    string `json:"role,omitempty"`    // "implementation" or "spec"; "" for an adopted session
	Branch  string `json:"branch,omitempty"`  // its branch
	Machine string `json:"machine,omitempty"` // "" = this machine
	Issue   int    `json:"issue,omitempty"`
	Title   string `json:"title,omitempty"`
	State   string `json:"state"` // working, draft, ready, queued, blocked, …
	PR      int    `json:"pr,omitempty"`
	Asks    string `json:"asks,omitempty"`
	Next    string `json:"next,omitempty"`
}

// Upcoming is an item that becomes a Waiting row once it is ready: a session
// not built yet, a wizard gated on other work.
type Upcoming struct {
	What     string `json:"what"`
	WaitsFor string `json:"waits_for"`
}

// Plan is work not yet started, in run order.
type Plan struct {
	Item         string   `json:"item"`
	ParallelWith []string `json:"parallel_with,omitempty"`
}

// LoadDoc reads and checks a nilsson JSON file.
func LoadDoc(path string) (Doc, error) {
	var d Doc
	b, err := os.ReadFile(path)
	if err != nil {
		return d, err
	}
	if err := json.Unmarshal(b, &d); err != nil {
		return d, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	if d.Version != Version {
		return d, fmt.Errorf("%s: schema version %d, tingfinn reads %d", filepath.Base(path), d.Version, Version)
	}
	return d, nil
}

// TrainVersion is the status.json schema version this build reads.
const TrainVersion = 1

// Train is a merge train's status.json, written by merge-train.sh each round.
type Train struct {
	Version    int       `json:"version"`
	Repo       string    `json:"repo"`
	UpdatedAt  time.Time `json:"updated_at"`
	Running    bool      `json:"running"`
	PID        int       `json:"pid"`
	StartedAt  time.Time `json:"started_at"`
	StopsAt    time.Time `json:"stops_at"`
	Queue      []Car     `json:"queue"`
	Next       int       `json:"next"`
	LastMerged *Event    `json:"last_merged"`
	LastPulled *Event    `json:"last_pulled"`
}

// Car is one PR on the train, in landing order.
type Car struct {
	PR         int    `json:"pr"`
	Title      string `json:"title"`
	MergeState string `json:"merge_state"` // BEHIND, BLOCKED, CLEAN, UNSTABLE, …
	CI         string `json:"ci"`          // running, passing, failing or "" (not checked: behind)
	Notify     string `json:"notify,omitempty"`
}

// Event is the last PR merged or pulled.
type Event struct {
	PR     int       `json:"pr"`
	At     time.Time `json:"at"`
	Reason string    `json:"reason,omitempty"`
}

// TrainDir is repo's ("owner/name") merge train state dir.
func TrainDir(repo string) string {
	base := os.Getenv("XDG_STATE_HOME")
	if base == "" {
		home, _ := os.UserHomeDir()
		base = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(base, "merge-train", strings.ReplaceAll(repo, "/", "_"))
}

// TrainPath is repo's status.json.
func TrainPath(repo string) string { return filepath.Join(TrainDir(repo), "status.json") }

// LoadTrain reads a status.json; ok is false when there is none. The train
// runs while its lock (the lock file beside status.json) is held; without a
// lock file, while its pid is alive. Whatever the file says otherwise.
func LoadTrain(path string) (t Train, ok bool, err error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return t, false, nil
	}
	if err != nil {
		return t, false, err
	}
	if err := json.Unmarshal(b, &t); err != nil {
		return t, false, fmt.Errorf("train status.json: %w", err)
	}
	if t.Version != TrainVersion {
		return t, false, fmt.Errorf("train status.json: schema version %d, tingfinn reads %d", t.Version, TrainVersion)
	}
	if held, known := lockHeld(filepath.Join(filepath.Dir(path), "lock")); known {
		t.Running = held
	} else if t.Running && !alive(t.PID) {
		t.Running = false
	}
	return t, true, nil
}

// lockHeld reports whether a process holds an flock on path, read from
// /proc/locks so the probe never takes the lock itself (a probe that took it
// could make the train's own flock -n fail). known is false when it cannot
// tell: no lock file, or no /proc/locks (not Linux).
func lockHeld(path string) (held, known bool) {
	var st syscall.Stat_t
	if err := syscall.Stat(path, &st); err != nil {
		return false, false
	}
	locks, err := os.ReadFile("/proc/locks")
	if err != nil {
		return false, false
	}
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	return flockOn(string(locks), path, st.Ino), true
}

// flockOn reports whether locks (/proc/locks) has an flock on inode ino of
// path. It matches the inode alone: on btrfs, stat's device is the
// subvolume's anonymous one while /proc/locks shows the superblock's, so the
// maj:min never agree. The holder's open files then confirm the path; when
// they cannot be read (another user's process, or one gone since, like
// flock(1) taking the lock on an inherited fd) the inode match stands. A
// holder pid reused by an unrelated process falls back to any process having
// path open, as the train's shell does. The price: an flock on another
// filesystem's file with the same inode, held by a process whose fds cannot
// be read, also reads as the train's.
func flockOn(locks, path string, ino uint64) bool {
	suffix := fmt.Sprintf(":%d", ino)
	for _, line := range strings.Split(locks, "\n") {
		f := strings.Fields(line)
		// "1: FLOCK ADVISORY WRITE <pid> <maj:min:ino> 0 EOF"; blocked waiters carry "->".
		if len(f) >= 6 && f[1] == "FLOCK" && strings.HasSuffix(f[5], suffix) && (opens(f[4], path) || anyOpens(path)) {
			return true
		}
	}
	return false
}

// opens reports whether process pid has path open; true when its fds cannot be read.
func opens(pid, path string) bool {
	has, readable := hasOpen(pid, path)
	return has || !readable
}

// anyOpens reports whether any process whose fds can be read has path open.
func anyOpens(path string) bool {
	procs, _ := os.ReadDir("/proc")
	for _, p := range procs {
		if has, _ := hasOpen(p.Name(), path); has {
			return true
		}
	}
	return false
}

func hasOpen(pid, path string) (has, readable bool) {
	dir := filepath.Join("/proc", pid, "fd")
	fds, err := os.ReadDir(dir)
	if err != nil {
		return false, false
	}
	for _, fd := range fds {
		if target, err := os.Readlink(filepath.Join(dir, fd.Name())); err == nil && target == path {
			return true, true
		}
	}
	return false, true
}

// alive reports whether process pid exists (EPERM: exists, not ours).
func alive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

// Stamp is a file's change stamp; "" when it does not exist.
func Stamp(path string) string {
	fi, err := os.Stat(path)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%d %d", fi.ModTime().UnixNano(), fi.Size())
}
