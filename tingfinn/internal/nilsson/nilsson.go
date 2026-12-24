// Package nilsson reads what the board shows besides GitHub: its two curated
// files (herr-nilsson's decisions, the dispatcher's sessions), a merge train's
// status.json and herdr's tabs and agents.
package nilsson

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Version is the schema version of the board files this build reads.
const Version = 1

// Doc is the board's curated layer, the decisions and sessions files merged
// (LoadBoard). Everything else on the board (tabs, PRs, train, triage) is read
// live. Schema: README.md.
type Doc struct {
	Repo      string
	Goal      string
	MergeMode MergeMode
	Waiting   []Waiting
	// Upcoming is what will wait on the user but cannot be acted on yet.
	Upcoming []Upcoming
	// Kids are the sessions file's kids, then the decisions file's adopted ones.
	Kids []Kid
	// Owners names who holds an open PR no kid lists (a worker, herr-nilsson),
	// by PR number.
	Owners map[int]string
	// Yours names the tabs the user marked their own: owned, never
	// unaccounted.
	Yours []string
	// Parked are the sessions put aside on purpose (ParkedSession).
	Parked []Parked
}

// Parked is a session put aside on purpose, until `parked drop`: nothing
// restarts or prompts it, and it is not idle.
type Parked struct {
	Name    string    `json:"name"`              // herdr agent name
	Machine string    `json:"machine,omitempty"` // "" = this machine
	Reason  string    `json:"reason"`            // why, and what it waits for
	Since   time.Time `json:"since"`
}

// IsYours reports whether the user marked t their own.
func (d Doc) IsYours(t Tab) bool { return slices.ContainsFunc(d.Yours, t.Named) }

// ParkedSession is the parked entry of the session name on machine.
func (d Doc) ParkedSession(machine, name string) (Parked, bool) {
	for _, p := range d.Parked {
		if p.Machine == machine && strings.EqualFold(p.Name, name) {
			return p, true
		}
	}
	return Parked{}, false
}

// MergeMode is which ready PRs are queued without asking the user, and when it was set.
type MergeMode struct {
	Mode  string `json:"mode"`
	SetAt string `json:"set_at"`
}

// Decisions is herr-nilsson's file: the run's goal, the merge mode, what waits
// on the user, the sessions it adopted or parked and the tabs the user marked theirs. herr-nilsson writes it,
// through the board commands, and tingfinn's t writes merge_mode (SetMergeMode);
// every writer goes through EditDecisions' lock.
type Decisions struct {
	Version   int        `json:"version"`
	Repo      string     `json:"repo"`
	UpdatedAt time.Time  `json:"updated_at"`
	Goal      string     `json:"goal,omitempty"`
	MergeMode MergeMode  `json:"merge_mode"`
	Waiting   []Waiting  `json:"waiting"`
	Upcoming  []Upcoming `json:"upcoming,omitempty"`
	Adopted   []Kid      `json:"adopted,omitempty"`
	Yours     []string   `json:"yours,omitempty"`
	Parked    []Parked   `json:"parked,omitempty"`
}

// Sessions is the dispatcher's file, written by it alone: the sessions it
// started and who owns which PR.
type Sessions struct {
	Version   int            `json:"version"`
	Repo      string         `json:"repo"`
	UpdatedAt time.Time      `json:"updated_at"`
	Kids      []Kid          `json:"kids"`
	Owners    map[int]string `json:"owners,omitempty"`
}

// Waiting is one item waiting on the user, with the tab where it is acted on.
// The list is in priority order: the first is the one herr-nilsson puts to the
// user now.
type Waiting struct {
	PR       int       `json:"pr,omitempty"`      // the PR it holds, if any
	Machine  string    `json:"machine,omitempty"` // herdr machine label; "" = this machine
	Tab      string    `json:"tab"`               // tab label, without herdr's "[N] " prefix
	What     string    `json:"what"`              // the item in full
	Action   string    `json:"action,omitempty"`  // what the user does, in a few words; "" = What
	Urgency  string    `json:"urgency,omitempty"` // "red", "yellow" or "grey" (README.md); anything else = not set
	Issue    int       `json:"issue,omitempty"`   // the ticket or spec it is tied to
	Unblocks string    `json:"unblocks"`
	Since    time.Time `json:"since"`
	Mail     string    `json:"mail,omitempty"` // the mail that raised it (sender, date, subject), so a stale row is traceable
	// ProductionIncident pings the user also during quiet hours.
	ProductionIncident bool   `json:"production_incident,omitempty"`
	Label              string `json:"-"` // the label of its live tab, which Tab may name by herdr id
	TabID              string `json:"-"` // and that tab's herdr id
}

// Text is the item in full: What, else Action.
func (w Waiting) Text() string {
	if strings.TrimSpace(w.What) == "" {
		return w.Action
	}
	return w.What
}

// Kid is one herdr agent session working in the repo: in the sessions file, an
// implementation or spec session the dispatcher started; in the decisions
// file's adopted, one herr-nilsson adopted. A session's own ticket subagents
// are its business and not on the board.
type Kid struct {
	Name    string `json:"name"`              // herdr agent name
	Role    string `json:"role,omitempty"`    // "implementation" or "spec"; "" for an adopted session
	Branch  string `json:"branch,omitempty"`  // its branch
	Repo    string `json:"repo,omitempty"`    // owner/name when its issue is another repo's
	Machine string `json:"machine,omitempty"` // "" = this machine
	Issue   int    `json:"issue,omitempty"`
	Title   string `json:"title,omitempty"`
	State   string `json:"state"` // working, draft, ready, queued, blocked, …
	PR      int    `json:"pr,omitempty"`
	Asks    string `json:"asks,omitempty"`
	Next    string `json:"next,omitempty"`
	Tab     string `json:"tab,omitempty"`   // its work tab's label
	Inbox   string `json:"inbox,omitempty"` // its mail.sh inbox name
	Adopted bool   `json:"-"`               // from the decisions file's adopted
	// The session asks for the yes its issue needs before it is built (#686).
	Proposal bool `json:"proposal,omitempty"`
}

// Upcoming is an item that becomes a Waiting row once it is ready: a session
// not built yet, a wizard gated on other work. All but What are optional:
// with After, the board draws it under what it waits on; What and WaitsFor
// are the text it falls back to. WaitsFor no longer counts once the last After
// is over.
type Upcoming struct {
	Issue    int     `json:"issue,omitempty"` // its ticket
	Also     []int   `json:"also,omitempty"`  // more tickets it covers
	Short    string  `json:"short,omitempty"` // 1-3 words, shown after #issue in place of What
	What     string  `json:"what"`
	WaitsFor string  `json:"waits_for"`
	After    []After `json:"after,omitempty"` // what it waits on; the first is its parent on the board
	Gate     string  `json:"gate,omitempty"`  // what no after covers: from the user (a window, a slot), or, beside an after, anything else
	// Waits is After as written, once the board has taken the waits that are over off After.
	Waits []After `json:"-"`
	Lane  string  `json:"lane,omitempty"` // the chain it belongs to
}

// After is one thing an upcoming item waits on: issue's PR merging, or its
// change being applied (Applied), in prod or staging.
type After struct {
	Issue int    `json:"issue"`
	On    string `json:"on,omitempty"` // "merge", "apply" (prod) or "apply:staging"
}

// LoadBoard reads the decisions and sessions files and merges them into one
// Doc. A path that is "" or names no file reads as empty.
func LoadBoard(decisions, sessions string) (Doc, error) {
	var d Doc
	var dec Decisions
	var ses Sessions
	if err := loadFile(decisions, &dec, &dec.Version); err != nil {
		return d, err
	}
	if err := loadFile(sessions, &ses, &ses.Version); err != nil {
		return d, err
	}
	d.Repo = dec.Repo
	if d.Repo == "" {
		d.Repo = ses.Repo
	}
	for i := range dec.Waiting {
		// A label copied from herdr's tab bar carries its position.
		_, dec.Waiting[i].Tab = splitLabel(dec.Waiting[i].Tab)
	}
	d.Goal, d.MergeMode, d.Waiting, d.Upcoming, d.Yours = dec.Goal, dec.MergeMode, dec.Waiting, dec.Upcoming, dec.Yours
	d.Parked = dec.Parked
	d.Kids, d.Owners = ses.Kids, ses.Owners
	for i := range d.Kids {
		// Another repo's numbers would name this repo's issues and PRs on the board.
		if d.Kids[i].Repo != "" {
			d.Kids[i].Issue, d.Kids[i].PR = 0, 0
		}
	}
	for _, k := range dec.Adopted {
		k.Adopted = true
		d.Kids = append(d.Kids, k)
	}
	return d, nil
}

// SetMergeMode writes mode, set today, as merge_mode into the decisions file
// at path (EditDecisions). A file not written yet is created holding the
// version, repo and mode.
func SetMergeMode(path, repo, mode string, now time.Time) error {
	return EditDecisions(path, repo, now, func(f Fields) error {
		f["merge_mode"] = Raw(MergeMode{Mode: mode, SetAt: now.Format("2006-01-02")})
		return nil
	})
}

// TabLabel is a tab's label without the "[N] " herdr's tab bar shows before it.
func TabLabel(s string) string {
	_, label := splitLabel(s)
	return label
}

// loadFile decodes the board file at path into v and checks its version; a
// missing file leaves v empty.
func loadFile(path string, v any, version *int) error {
	if path == "" {
		return nil
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, v); err != nil {
		return fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	if *version != Version {
		return fmt.Errorf("%s: schema version %d, tingfinn reads %d", filepath.Base(path), *version, Version)
	}
	return nil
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
	Left       bool      `json:"-"` // the file says running and no train does: killed, or the machine went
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
	defer func() { t.Left = t.Left && !t.Running }()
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
	t.Left = t.Running
	if held, known := lockHeld(filepath.Join(filepath.Dir(path), "lock")); known {
		t.Running = held
	} else if t.Running && !alive(t.PID) {
		t.Running = false
	}
	return t, true, nil
}

// BootTime is when this machine started, zero when it cannot tell (not Linux).
var BootTime = sync.OnceValue(func() time.Time {
	b, _ := os.ReadFile("/proc/stat")
	_, after, _ := strings.Cut(string(b), "\nbtime ")
	line, _, _ := strings.Cut(after, "\n")
	sec, err := strconv.ParseInt(line, 10, 64)
	if err != nil { // coverage-ignore: /proc/stat on Linux always has btime
		return time.Time{} // coverage-ignore: only without /proc/stat
	} // coverage-ignore: only without /proc/stat
	return time.Unix(sec, 0)
})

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

// StickyRole is Pibbi's sticky role, from role-state.json in the agent
// directory (${PI_CODING_AGENT_DIR:-~/.pi/agent}); "" when unreadable.
func StickyRole() string {
	dir := os.Getenv("PI_CODING_AGENT_DIR")
	if dir == "" {
		home, _ := os.UserHomeDir()
		dir = filepath.Join(home, ".pi", "agent")
	}
	var s struct {
		Role any `json:"role"`
	}
	b, err := os.ReadFile(filepath.Join(dir, "role-state.json"))
	if err != nil || json.Unmarshal(b, &s) != nil {
		return ""
	}
	r, _ := s.Role.(string)
	return r
}

// Stamp is a file's change stamp; "" when it does not exist.
func Stamp(path string) string {
	fi, err := os.Stat(path)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%d %d", fi.ModTime().UnixNano(), fi.Size())
}
