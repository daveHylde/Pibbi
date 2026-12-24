package dash

// How full the temp directory's file system is: read every few seconds, always
// shown in the slots card and mailed by the watch from tmpWarn, as is a disk
// with little room left for the session folders. From tmpWarn the board also
// starts tmp-clean, when its deleting is on (tmpclean_board.go). A command that fills either is warned,
// then stopped (runaway.go). One of the watching boards acts.

import (
	"cmp"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

const (
	tmpWarn   = 80 // percent used from which it is shown and mailed
	tmpRed    = 95
	tmpEvery  = 5 * time.Second
	tmpGroups = 5 // how many groups of names, and session folders, a mail lists
	tmpKey    = "tmp"

	diskLow     = 50 << 30        // free bytes under which the session folders' disk is mailed
	diskKey     = "disk"          //
	folderEvery = 5 * time.Minute // between two walks of the session folders
)

// fsUse is a file system's inodes and blocks, as statfs counts them, and the
// user's own quota on it.
type fsUse struct {
	files, ffree, blocks, bfree, bavail uint64
	bsize                               uint64
	quota                               quotaUse
}

// quotaUse is what the user's files take of their hard limits, inodes and bytes;
// a limit of 0 is none.
type quotaUse struct{ inodes, inodeLimit, space, spaceLimit uint64 }

// userQuota reads the user's quota on dir's file system. Only Linux is read
// (quota_linux.go).
var userQuota = func(string) quotaUse { // coverage-ignore: replaced on Linux, where the tests run
	return quotaUse{} // coverage-ignore: replaced on Linux, where the tests run
} // coverage-ignore: closes the default above

// statFS reads dir's file system. It cannot be read where no file of this
// package replaces it (tmpfs_unix.go: Linux and macOS), so nothing is shown or
// mailed there.
var statFS = func(string) (fsUse, error) { // coverage-ignore: replaced on Linux, where the tests run
	return fsUse{}, errors.ErrUnsupported // coverage-ignore: replaced on Linux, where the tests run
} // coverage-ignore: closes the default above

// shares are the percent used of inodes and of space, as df counts them; 0 for
// one the file system does not count.
func (u fsUse) shares() (inodes, space int) {
	share := func(used, free uint64) int {
		if used+free == 0 {
			return 0
		}
		return int(used * 100 / (used + free))
	}
	return share(u.files-u.ffree, u.ffree), share(u.blocks-u.bfree, u.bavail)
}

// shares are the percent of its hard limits the user's files take; 0 for none.
func (q quotaUse) shares() (inodes, space int) {
	share := func(used, limit uint64) int {
		if limit == 0 {
			return 0
		}
		return int(min(used, limit) * 100 / limit)
	}
	return share(q.inodes, q.inodeLimit), share(q.space, q.spaceLimit)
}

// tmpFull is the temp directory as last read.
type tmpFull struct {
	inodes, space int
	// the shares of the user's quota
	qinodes, qspace int
	failed          bool // it could not be read
	// what is used of it
	usedBytes, usedFiles uint64
	list                 string // what fills it, until the mail that was due has it
	readAt               time.Time
	reading, read        bool
	listing              bool
	// diskFree is the free bytes of the session folders' disk; diskRead whether
	// they are known.
	diskFree uint64
	diskRead bool
}

// folderSizes is the session folders as last walked.
type folderSizes struct {
	entries       []entryUse
	at            time.Time
	reading, read bool
}

// pct is the highest of the shares; 0 when none could be read.
func (t tmpFull) pct() int { return max(t.inodes, t.space, t.qinodes, t.qspace) }

// shareText names the shares behind pct: the quota's too when it is what counts.
func (t tmpFull) shareText() string {
	s := fmt.Sprintf("inodes %d%%, space %d%%", t.inodes, t.space)
	if max(t.qinodes, t.qspace) <= max(t.inodes, t.space) {
		return " (" + s + ")"
	}
	return fmt.Sprintf(": your user quota on it (inodes %d%%, space %d%%; the whole file system: %s)", t.qinodes, t.qspace, s)
}

// MachineTmp is the temp directory the board reads: TMPDIR, else /tmp. A Pibbi
// session's own folder, which a board started from its shell inherits, is on
// disk and counts as /tmp (docs/session-temp-folders.md).
func MachineTmp() string {
	dir := os.TempDir()
	cache, err := os.UserCacheDir()
	if err == nil && filepath.Dir(filepath.Clean(dir)) == sessionTmpRoot(cache) {
		return "/tmp"
	}
	return dir
}

// WatchTemp has this board, one that hands out work, act on the temp space: the
// largest session folders, and runaway commands.
func (m *Model) WatchTemp() {
	cache, err := os.UserCacheDir()
	if err != nil {
		return // coverage-ignore: no home directory
	} // coverage-ignore: closes the branch above
	state := filepath.Dir(nilsson.MailRoot())
	m.tmpState, m.sessionRoot = filepath.Join(state, "tmp-watch"), sessionTmpRoot(cache)
	m.sessionStates = filepath.Join(filepath.Dir(state), "pibbi", "sessions")
}

// leads reports whether this board is the one that acts for the machine: of the
// watching boards, the one holding the lock. Without a state folder each
// watching board does.
func (m *Model) leads() bool {
	switch {
	case !m.Watch:
		return false
	case m.tmpState == "" || m.tmpLock != nil:
		return true
	}
	if err := os.MkdirAll(m.tmpState, 0o700); err != nil {
		return false
	}
	f, err := os.OpenFile(filepath.Join(m.tmpState, "lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return false // coverage-ignore: the folder was just made
	} // coverage-ignore: closes the branch above
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return false
	}
	m.tmpLock = f
	return true
}

// releaseTmp lets another board lead, as the end of this process does.
func (m *Model) releaseTmp() {
	if m.tmpLock != nil {
		m.tmpLock.Close()
		m.tmpLock = nil
	}
}

// tmpCmd reads how full TmpDir's file system, and the session folders' disk,
// are. What walks entries runs after it, on its own.
func (m *Model) tmpCmd() tea.Cmd {
	now := m.now()
	if m.TmpDir == "" || m.tmp.reading || !m.tmp.readAt.IsZero() && now.Sub(m.tmp.readAt) < tmpEvery {
		return nil
	}
	m.tmp.reading, m.tmp.readAt = true, now
	dir, root, stat := m.TmpDir, m.sessionRoot, m.statTmp
	return func() tea.Msg {
		t := tmpFull{readAt: now, read: true}
		u, err := stat(dir)
		if err == nil {
			t.inodes, t.space = u.shares()
			t.qinodes, t.qspace = u.quota.shares()
			// the user's quota is their share of these, not more on top
			t.usedBytes, t.usedFiles = (u.blocks-u.bfree)*u.bsize, u.files-u.ffree
		}
		t.failed = err != nil || u.files == 0 && u.blocks == 0
		if root != "" {
			// the disk is that of the nearest folder there is: the root comes with the first session
			for d := root; ; d = filepath.Dir(d) {
				du, err := stat(d)
				if errors.Is(err, os.ErrNotExist) && d != filepath.Dir(d) {
					continue
				}
				t.diskFree, t.diskRead = du.bavail*du.bsize, err == nil && du.blocks != 0
				break
			}
		}
		return applyMsg(func(m *Model) tea.Cmd {
			t.list, t.listing = m.tmp.list, m.tmp.listing
			m.tmp = t
			clean := m.cleanTmpCmd(t.pct()) // each open board's, not the leader's only
			if !m.Watch {
				return clean
			}
			m.leader = m.leads()
			if !m.leader {
				return clean
			}
			return tea.Batch(clean, m.listCmd(), m.foldersCmd(), m.runawayCmd())
		})
	}
}

// listCmd lists what fills a nearly full temp directory, when the watch has a
// mail to write about it: there can be very many entries.
func (m *Model) listCmd() tea.Cmd {
	m.loadWatch()
	if p := m.watch.problems[tmpKey]; m.tmp.pct() < tmpWarn || m.tmp.listing || m.tmp.list != "" || p != nil && !p.due(m.now()) {
		return nil
	}
	m.tmp.listing = true
	dir, now, measure, procs := m.TmpDir, m.now(), m.measureTmp, m.procs
	states, root := m.sessionStates, m.sessionRoot
	return func() tea.Msg {
		entries, err := measure(dir, nil)
		list := ""
		if err != nil {
			list = "its entries could not be listed: " + oneLine(err.Error())
		} else {
			list = groupList(entries, now, holderSessions(dir, procs(), readSessionSet(states, root)))
		}
		return applyMsg(func(m *Model) tea.Cmd {
			m.tmp.list, m.tmp.listing = list, false
			return nil
		})
	}
}

// foldersCmd walks the session folders every folderEvery.
func (m *Model) foldersCmd() tea.Cmd {
	now := m.now()
	if m.sessionRoot == "" || m.folders.reading || !m.folders.at.IsZero() && now.Sub(m.folders.at) < folderEvery {
		return nil
	}
	m.folders.reading, m.folders.at = true, now
	root, measure := m.sessionRoot, m.measureTmp
	return func() tea.Msg {
		entries, err := measure(root, nil)
		return applyMsg(func(m *Model) tea.Cmd {
			m.folders.reading = false
			m.folders.entries, m.folders.read = entries, err == nil || errors.Is(err, os.ErrNotExist)
			return nil
		})
	}
}

// holderSessions names, for each entry of dir, the sessions whose processes
// hold a file open in it or work in it.
func holderSessions(dir string, table []proc, set sessionSet) map[string][]string {
	all, out := byPID(table), map[string][]string{}
	for _, p := range table {
		held := p.holds(dir)
		if len(held) == 0 {
			continue
		}
		s, ok := set.sessionOf(all, p)
		if !ok {
			continue
		}
		label := set.label(s.PID, s.Start)
		for _, name := range held {
			if !slices.Contains(out[name], label) {
				out[name] = append(out[name], label)
			}
		}
	}
	return out
}

// judgeTmp raises a temp directory that is nearly full, and a disk with little
// room for the session folders. Until they were read, and between the listings,
// the problems are kept as they are.
func (m *Model) judgeTmp(r *round) {
	switch t := m.tmp; {
	case m.TmpDir == "" || t.read && (t.pct() < tmpWarn || !m.leader):
	case t.list == "":
		r.keep(tmpKey)
	default:
		r.raise(tmpKey, fmt.Sprintf("%s is %d%% full%s; %s; have the sessions that own the files clean up",
			m.TmpDir, t.pct(), t.shareText(), t.list))
		m.tmp.list = ""
	}
	switch t := m.tmp; {
	case m.sessionRoot == "" || t.read && (!t.diskRead || t.diskFree >= diskLow || !m.leader):
	case !t.read || !m.folders.read:
		r.keep(diskKey)
	default:
		r.raise(diskKey, fmt.Sprintf("the disk with the session folders (%s) has %s free; %s",
			m.sessionRoot, size(t.diskFree), folderList(m.folders.entries, readSessionSet(m.sessionStates, m.sessionRoot))))
	}
}

// folderList names the largest session folders, each with its session.
func folderList(entries []entryUse, set sessionSet) string {
	top := slices.SortedFunc(slices.Values(entries), func(a, b entryUse) int {
		return cmp.Or(cmp.Compare(b.bytes, a.bytes), strings.Compare(a.name, b.name))
	})
	var out []string
	for _, e := range top[:min(len(top), tmpGroups)] {
		s := e.name + " " + size(e.bytes)
		for _, f := range set.folders {
			if filepath.Base(f.Path) == e.name && f.Session != "" {
				who := set.label(f.PID, f.Started)
				if strings.HasPrefix(who, "pid ") {
					who = f.Session
				}
				s += " (session " + who + ")"
			}
		}
		out = append(out, s)
	}
	if len(out) == 0 {
		return "no session folder takes any of it"
	}
	return "largest session folders: " + strings.Join(out, ", ")
}

// size is n bytes in the largest unit that keeps it readable.
func size(n uint64) string {
	if n < 1<<10 {
		return fmt.Sprintf("%d B", n)
	}
	v, unit := float64(n)/(1<<10), 0
	for ; v >= 1<<10 && unit < 3; unit++ {
		v /= 1 << 10
	}
	return fmt.Sprintf("%.1f %s", v, []string{"KB", "MB", "GB", "TB"}[unit])
}

// tmpSt is the colour of a temp directory pct percent full.
func tmpSt(pct int) lipgloss.Style {
	if pct >= tmpRed {
		return errSt
	}
	return warnSt
}

// tmpShown is the temp directory's line as styled text: how full it is, or that
// it cannot be told.
func (t tmpFull) tmpShown() (string, lipgloss.Style) {
	switch {
	case t.failed:
		return "not readable", dim
	case t.pct() < tmpWarn:
		return fmt.Sprintf("%d%% full", t.pct()), plain
	}
	return fmt.Sprintf("%d%% full", t.pct()), tmpSt(t.pct())
}

// tmpLine is the slots card's line.
func tmpLine(t tmpFull) string {
	s, st := t.tmpShown()
	if t.failed {
		return fmt.Sprintf("%-7s", "/tmp") + st.Render(s)
	}
	return meter("/tmp", float64(t.pct())/100, st, strings.TrimSuffix(s, " full"))
}

// tmpRow puts the temp directory in the snapshot.
func (m *Model) tmpRow(b *ovBuilder) {
	if m.TmpDir == "" || !m.tmp.read {
		return
	}
	s, st := m.tmp.tmpShown()
	b.line("tmp", "/tmp: "+s, st)
}

// group is the entries whose names share a prefix.
type group struct {
	name         string
	count        int
	bytes, files uint64
	oldest       time.Time
	sessions     []string
}

// groupList names the largest groups of names by size and by number of files,
// each with the sessions that hold its entries.
func groupList(entries []entryUse, now time.Time, sessions map[string][]string) string {
	groups := map[string]*group{}
	for _, e := range entries {
		key := nameGroup(e.name)
		g := groups[key]
		if g == nil {
			g = &group{name: key, oldest: e.mod}
			groups[key] = g
		}
		g.count++
		g.bytes += e.bytes
		g.files += e.files
		if e.mod.Before(g.oldest) {
			g.oldest = e.mod
		}
		for _, s := range sessions[e.name] {
			if !slices.Contains(g.sessions, s) {
				g.sessions = append(g.sessions, s)
			}
		}
	}
	top := func(of func(*group) uint64) string {
		sorted := slices.SortedFunc(maps.Values(groups), func(a, b *group) int {
			return cmp.Or(cmp.Compare(of(b), of(a)), strings.Compare(a.name, b.name))
		})
		var out []string
		for _, g := range sorted[:min(len(sorted), tmpGroups)] {
			age := now.Sub(g.oldest)
			s := fmt.Sprintf("%d min", mins(age))
			switch {
			case age >= 48*time.Hour:
				s = fmt.Sprintf("%d d", int(age.Hours())/24)
			case age >= time.Hour:
				s = fmt.Sprintf("%d h", int(age.Hours()))
			}
			s = fmt.Sprintf("%s ×%d (%s, %s, oldest %s", g.name, g.count, size(g.bytes), plural(int(g.files), "file"), s)
			if len(g.sessions) > 0 {
				slices.Sort(g.sessions)
				s += ", session " + strings.Join(g.sessions, " and ")
			}
			out = append(out, s+")")
		}
		return strings.Join(out, ", ")
	}
	return "largest by size: " + top(func(g *group) uint64 { return g.bytes }) + "; most files: " + top(func(g *group) uint64 { return g.files })
}

// nameGroup is name without the part that makes a temp name its own: a run of
// digits at its end, else the last of its parts when that looks random (a digit,
// or mkdtemp's six characters) and every part with a digit before it. An
// extension stays.
func nameGroup(name string) string {
	if ext := filepath.Ext(name); len(ext) > 1 && len(ext) <= 5 && len(ext) < len(name) && !strings.ContainsAny(ext, "0123456789") {
		if stem := strings.TrimSuffix(name, ext); nameGroup(stem) != stem {
			return nameGroup(stem) + ext
		}
		return name
	}
	digit := func(s string) bool { return strings.ContainsAny(s, "0123456789") }
	if rest := strings.TrimRight(name, "0123456789"); len(name)-len(rest) >= 4 {
		return rest + "*"
	}
	rest := name
	if i := strings.LastIndexAny(rest, "-_."); i >= 0 && (len(rest)-i-1 == 6 || digit(rest[i+1:])) {
		for rest = rest[:i]; ; rest = rest[:i] {
			if i = strings.LastIndexAny(rest, "-_."); i < 0 || !digit(rest[i+1:]) {
				return name[:len(rest)+1] + "*"
			}
		}
	}
	if len(name) > 6 && !strings.ContainsAny(name, "-_.") && digit(name[len(name)-6:]) {
		return name[:len(name)-6] + "*"
	}
	return name
}
