package dash

// How full the temp directory's file system is: read once a minute, shown in the
// slots card from tmpWarn and mailed by the watch. From tmpWarn the board also
// starts tmp-clean (tmpclean_board.go). No work is held back.

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

const (
	tmpWarn   = 80 // percent used from which it is shown and mailed
	tmpRed    = 95
	tmpEvery  = time.Minute
	tmpGroups = 5 // how many groups of names the mail lists
	tmpKey    = "tmp"
)

// fsUse is a file system's inodes and blocks, as statfs counts them, and the
// user's own quota on it.
type fsUse struct {
	files, ffree, blocks, bfree, bavail uint64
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
	list            string // what fills it; "" when no mail was due at this read
	readAt          time.Time
	reading, read   bool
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

// tmpCmd reads TmpDir's file system once a minute. The entries are listed only
// when the watch has a mail to write about them: there can be very many.
func (m *Model) tmpCmd() tea.Cmd {
	now := m.now()
	if m.TmpDir == "" || m.tmp.reading || !m.tmp.readAt.IsZero() && now.Sub(m.tmp.readAt) < tmpEvery {
		return nil
	}
	m.tmp.reading, m.tmp.readAt = true, now
	due := false
	if m.Watch {
		m.loadWatch()
		p := m.watch.problems[tmpKey]
		due = p == nil || p.due(now)
	}
	dir, stat, list := m.TmpDir, m.statTmp, m.listTmp
	return func() tea.Msg {
		t := tmpFull{readAt: now, read: true}
		if u, err := stat(dir); err == nil {
			t.inodes, t.space = u.shares()
			t.qinodes, t.qspace = u.quota.shares()
		}
		if due && t.pct() >= tmpWarn {
			t.list = tmpList(dir, now, list)
		}
		return applyMsg(func(m *Model) tea.Cmd {
			m.tmp = t
			return m.cleanTmpCmd(t.pct())
		})
	}
}

// judgeTmp raises a temp directory that is nearly full. Until it was read, and
// between the listings, the problem is kept as it is.
func (m *Model) judgeTmp(r *round) {
	switch t := m.tmp; {
	case m.TmpDir == "" || t.read && t.pct() < tmpWarn:
	case t.list == "":
		r.keep(tmpKey)
	default:
		r.raise(tmpKey, fmt.Sprintf("%s is %d%% full%s; %s; have the sessions that own the files clean up",
			m.TmpDir, t.pct(), t.shareText(), t.list))
	}
}

// tmpSt is the colour of a temp directory pct percent full.
func tmpSt(pct int) lipgloss.Style {
	if pct >= tmpRed {
		return errSt
	}
	return warnSt
}

// tmpLine is the slots card's line for pct.
func tmpLine(pct int) string {
	return meter("/tmp", float64(pct)/100, tmpSt(pct), fmt.Sprintf("%d%%", pct))
}

// tmpRow puts a nearly full temp directory in the snapshot.
func (m *Model) tmpRow(b *ovBuilder) {
	if pct := m.tmp.pct(); pct >= tmpWarn {
		b.line("tmp", fmt.Sprintf("/tmp: %d%% full", pct), tmpSt(pct))
	}
}

// group is the entries whose names share a prefix.
type group struct {
	name   string
	count  int
	oldest time.Time
}

// tmpList names dir's largest groups of names, with count and age.
func tmpList(dir string, now time.Time, list func(string, func(string, time.Time)) error) string {
	groups := map[string]*group{}
	err := list(dir, func(name string, mod time.Time) {
		key := nameGroup(name)
		g := groups[key]
		if g == nil {
			g = &group{name: key, oldest: mod}
			groups[key] = g
		}
		g.count++
		if mod.Before(g.oldest) {
			g.oldest = mod
		}
	})
	if err != nil {
		return "its entries could not be listed: " + oneLine(err.Error())
	}
	top := slices.SortedFunc(maps.Values(groups), func(a, b *group) int {
		return cmp.Or(cmp.Compare(b.count, a.count), strings.Compare(a.name, b.name))
	})
	var out []string
	for _, g := range top[:min(len(top), tmpGroups)] {
		age := now.Sub(g.oldest)
		s := fmt.Sprintf("%d min", mins(age))
		switch {
		case age >= 48*time.Hour:
			s = fmt.Sprintf("%d d", int(age.Hours())/24)
		case age >= time.Hour:
			s = fmt.Sprintf("%d h", int(age.Hours()))
		}
		out = append(out, fmt.Sprintf("%s ×%d (oldest %s)", g.name, g.count, s))
	}
	return "largest groups of names: " + strings.Join(out, ", ")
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

// listDir calls each for every entry of dir, reading them in batches: there can
// be hundreds of thousands. One removed while listing is skipped.
func listDir(dir string, each func(name string, mod time.Time)) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer f.Close()
	for {
		entries, err := f.ReadDir(1000)
		for _, e := range entries {
			if i, err := e.Info(); err == nil {
				each(e.Name(), i.ModTime())
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err // coverage-ignore: a directory that opens and then fails to read
		} // coverage-ignore: closes the branch above
	}
}
