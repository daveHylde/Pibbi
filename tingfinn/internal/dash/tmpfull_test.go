package dash

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"
)

// tmpOrg is a watching board with a faked temp directory: its fullness and its
// entries. Nothing here reads or fills the real one.
type tmpOrg struct {
	*org
	use     fsUse
	useErr  error
	names   map[string]time.Duration // name → age
	sizes   map[string][2]uint64     // name → bytes, files; a name without is one empty file
	folders map[string]uint64        // session folder → bytes
	disk    fsUse                    // the disk with the session folders
	table   []proc                   // the processes
	listErr error
	listed  int
	// the board's state, the session folders' root and the sessions' state files
	state, root, states string
}

// inodes is a file system with p percent of its inodes used and its space empty.
func inodes(p uint64) fsUse {
	return fsUse{files: 100, ffree: 100 - p, blocks: 100, bfree: 100, bavail: 100}
}

func newTmpOrg(t *testing.T) *tmpOrg {
	o := &tmpOrg{org: newOrg(t), use: inodes(10), names: map[string]time.Duration{"leak-000001": time.Hour}, disk: freeDisk(500)}
	o.state, o.root, o.states = t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("XDG_STATE_HOME", t.TempDir()) // the sessions' mailboxes
	o.fake()
	return o
}

// freeDisk is a disk with gb GB free.
func freeDisk(gb uint64) fsUse {
	return fsUse{blocks: 1000, bfree: gb, bavail: gb, bsize: 1 << 30}
}

func (o *tmpOrg) fake() {
	o.m.SlotsScript, o.m.TmpDir = "slots.ts", "/faked/tmp"
	o.m.tmpState, o.m.sessionRoot, o.m.sessionStates = o.state, o.root, o.states
	m := o.m
	o.t.Cleanup(m.releaseTmp)
	o.m.statTmp = func(dir string) (fsUse, error) {
		if dir != "/faked/tmp" {
			return o.disk, nil
		}
		return o.use, o.useErr
	}
	o.m.measureTmp = func(dir string, want func(string) bool) ([]entryUse, error) {
		var out []entryUse
		if filepath.Dir(dir) == o.root { // one session folder: what is in it is one file, f
			if b, ok := o.folders[filepath.Base(dir)]; ok && (want == nil || want("f")) {
				out = append(out, entryUse{name: "f", bytes: b, files: 1, mod: o.now})
			}
			return out, nil
		}
		if dir != "/faked/tmp" {
			for name, b := range o.folders {
				if want == nil || want(name) {
					out = append(out, entryUse{name: name, bytes: b, files: 1, mod: o.now})
				}
			}
			return out, nil
		}
		if want == nil {
			o.listed++ // a listing for a mail; the runaway watch looks at held entries
		}
		for name, age := range o.names {
			if want == nil || want(name) {
				size, ok := o.sizes[name]
				if !ok {
					size = [2]uint64{0, 1}
				}
				out = append(out, entryUse{name: name, bytes: size[0], files: size[1], mod: o.now.Add(-age)})
			}
		}
		return out, o.listErr
	}
	o.m.procs = func() []proc { return o.table }
}

// later moves the clock, reads the temp directory and runs a watch round,
// returning the mails it sent.
func (o *tmpOrg) later(d time.Duration) []string {
	o.t.Helper()
	o.now = o.now.Add(d)
	drive(o.t, o.m, o.m.tmpCmd())
	return o.after(0)
}

// card is the dashboard's lines about /tmp, styled.
func (o *tmpOrg) card() string {
	var out []string
	for _, r := range o.m.ovRows(160, false) {
		for _, l := range r.lines {
			if strings.Contains(ansi.Strip(l), "/tmp ") {
				out = append(out, l)
			}
		}
	}
	return strings.Join(out, "\n")
}

func TestTmpFromEightyPercentShowsAndMails(t *testing.T) {
	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	o := newTmpOrg(t)
	o.use = inodes(79)
	if got := o.later(time.Minute); len(got) != 0 {
		t.Fatalf("79%%: mailed %q", got)
	}
	if card := o.card(); !strings.Contains(ansi.Strip(card), "79%") || strings.Contains(card, warnSt.Render("79%")) || strings.Contains(card, errSt.Render("79%")) {
		t.Errorf("79%%: card %q", card)
	}
	o.use = inodes(80)
	got := o.later(time.Minute)
	if len(got) != 1 || !strings.Contains(got[0], "from tingfinn: /faked/tmp is 80% full (inodes 80%, space 0%)") {
		t.Fatalf("80%%: mails %q", got)
	}
	if card := o.card(); !strings.Contains(card, warnSt.Render("80%")) {
		t.Errorf("80%%: card %q", card)
	}
	// the space counts when it is the higher, as df counts it: the reserved blocks are not free
	o.use = fsUse{files: 100, ffree: 90, blocks: 100, bfree: 10, bavail: 5}
	o.later(time.Minute)
	if card := o.card(); !strings.Contains(card, warnSt.Render("94%")) {
		t.Errorf("94%% space: card %q", card)
	}
	o.use = inodes(95)
	o.later(time.Minute)
	if card := o.card(); !strings.Contains(card, errSt.Render("95%")) {
		t.Errorf("95%%: card %q", card)
	}
	b := ovBuilder{w: 400}
	o.m.slotsRows(&b)
	if len(b.rows) == 0 || !strings.Contains(ansi.Strip(b.rows[0].lines[0]), "/tmp: 95% full") {
		t.Errorf("snapshot lines %+v", b.rows)
	}
}

func TestTmpMailIsRepeatedUntilBelowEighty(t *testing.T) {
	o := newTmpOrg(t)
	o.use = inodes(85)
	mails := func(d time.Duration, want int, why string) string {
		t.Helper()
		got := o.later(d)
		if len(got) != want {
			t.Fatalf("%s: mails %q, want %d", why, got, want)
		}
		return strings.Join(got, "")
	}
	mails(0, 1, "first")
	mails(14*time.Minute, 0, "not yet due")
	if o.listed != 1 {
		t.Errorf("listed %d times for one mail", o.listed)
	}
	if got := mails(time.Minute, 1, "first repeat"); !strings.Contains(got, "told once before") {
		t.Errorf("repeat %q", got)
	}
	// a restarted board keeps the problem until it has read the temp directory
	o.m.releaseTmp()
	o.start()
	o.fake()
	if got := o.after(30 * time.Minute); len(got) != 0 {
		t.Fatalf("before the first read: mailed %q", got)
	}
	if got := mails(time.Minute, 1, "after the restart"); !strings.Contains(got, "told 2 times before") {
		t.Errorf("after the restart %q", got)
	}
	o.use = inodes(79)
	mails(30*time.Minute, 0, "below")
	o.use = inodes(80)
	if got := mails(time.Minute, 1, "full again"); strings.Contains(got, "before") {
		t.Errorf("full again %q", got)
	}
}

func TestTmpMailNamesTheLargestBySizeAndByFilesWithTheirSession(t *testing.T) {
	o := newTmpOrg(t)
	o.use = inodes(90)
	o.names = map[string]time.Duration{"repo-111111": 3 * time.Hour, "repo-222222": time.Minute, "leak-1000": 2 * time.Minute, "one.log": 0}
	o.sizes = map[string][2]uint64{"repo-111111": {2 << 30, 10}, "repo-222222": {1 << 30, 10}, "leak-1000": {4096, 5000}, "one.log": {5 << 20, 1}}
	o.table = []proc{
		{PID: 100, PPID: 1, PGRP: 100, SID: 100, Start: "s100", Comm: "pi"},
		{PID: 200, PPID: 100, PGRP: 200, SID: 200, Start: "s200", Comm: "bash", Cwd: "/faked/tmp/repo-222222"},
	}
	writeSessionState(t, o.states, 100, "s100", "spec7-owner", "w:p1")
	got := o.later(0)
	if len(got) != 1 {
		t.Fatalf("mails %q", got)
	}
	want := "largest by size: repo-* ×2 (3.0 GB, 20 files, oldest 3 h, session spec7-owner), one.log ×1 (5.0 MB, 1 file, oldest 0 min), leak-* ×1 (4.0 KB, 5000 files, oldest 2 min); " +
		"most files: leak-* ×1 (4.0 KB, 5000 files, oldest 2 min), repo-* ×2 (3.0 GB, 20 files, oldest 3 h, session spec7-owner), one.log ×1 (5.0 MB, 1 file, oldest 0 min); "
	if !strings.Contains(got[0], want) {
		t.Errorf("mail %q\nlacks %q", got[0], want)
	}
	if !strings.Contains(got[0], "clean up") {
		t.Errorf("mail %q asks for no cleanup", got[0])
	}
}

// writeSessionState writes the session state a session publishes for pid.
func writeSessionState(t *testing.T, dir string, pid int, start, name, pane string) {
	t.Helper()
	b := fmt.Sprintf(`{"pid":%d,"started":%q,"name":%q,"pane":%q}`, pid, start, name, pane)
	if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%d.json", pid)), []byte(b), 0o600); err != nil {
		t.Fatal(err)
	}
}

// sessionFolder makes a session folder with an owner record in o's root.
func (o *tmpOrg) sessionFolder(name, session string, pid int, start string) string {
	o.t.Helper()
	dir := filepath.Join(o.root, name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		o.t.Fatal(err)
	}
	b := fmt.Sprintf(`{"session":%q,"pid":%d,"started":%q}`, session, pid, start)
	if err := os.WriteFile(filepath.Join(dir, ".owner.json"), []byte(b), 0o600); err != nil {
		o.t.Fatal(err)
	}
	return dir
}

func TestADiskWithLittleFreeIsMailedWithTheLargestSessionFolders(t *testing.T) {
	o := newTmpOrg(t)
	o.sessionFolder("aaaaaa", "s-one", 100, "s100")
	o.sessionFolder("bbbbbb", "s-two", 101, "s101")
	writeSessionState(t, o.states, 101, "s101", "spec7-owner", "w:p1")
	o.folders = map[string]uint64{"aaaaaa": 1 << 30, "bbbbbb": 12 << 30}
	o.disk = freeDisk(50)
	for range 3 {
		if got := o.later(time.Minute); len(got) != 0 {
			t.Fatalf("50 GB free: mails %q", got)
		}
	}
	o.disk = freeDisk(49)
	all := strings.Join(append(o.later(time.Minute), o.later(time.Minute)...), "")
	want := "the disk with the session folders (" + o.root + ") has 49.0 GB free; largest session folders: bbbbbb 12.0 GB (session spec7-owner), aaaaaa 1.0 GB (session s-one)"
	if !strings.Contains(all, want) {
		t.Errorf("mails %q\nlack %q", all, want)
	}
}

func TestOnlyOneOfSeveralBoardsMailsAboutTmp(t *testing.T) {
	first := newTmpOrg(t)
	first.use = inodes(85)
	if got := first.later(0); len(got) != 1 {
		t.Fatalf("first board: %q", got)
	}
	second := newTmpOrg(t)
	second.state, second.m.tmpState = first.state, first.state
	second.use = inodes(85)
	if got := second.later(0); len(got) != 0 {
		t.Errorf("second board: %q", got)
	}
}

func TestTmpThatCannotBeReadMailsNothing(t *testing.T) {
	for name, set := range map[string]func(*tmpOrg){
		"an error":  func(o *tmpOrg) { o.use, o.useErr = inodes(99), errors.ErrUnsupported },
		"no totals": func(o *tmpOrg) { o.use = fsUse{} },
		"not set":   func(o *tmpOrg) { o.use, o.m.TmpDir = inodes(99), "" },
	} {
		o := newTmpOrg(t)
		set(o)
		got := o.later(time.Minute)
		card, want := ansi.Strip(o.card()), "/tmp   not readable"
		if name == "not set" {
			want = ""
		}
		if len(got) != 0 || !strings.Contains(card, want) || (want == "") != (card == "") {
			t.Errorf("%s: mails %q, card %q", name, got, card)
		}
	}
	// entries that cannot be listed still leave the warning
	o := newTmpOrg(t)
	o.use, o.names, o.listErr = inodes(99), nil, errors.New("permission denied")
	if got := o.later(time.Minute); len(got) != 1 || !strings.Contains(got[0], "could not be listed: permission denied") {
		t.Errorf("unlisted: mails %q", got)
	}
}

func TestTheTickReadsTmpEveryFiveSeconds(t *testing.T) {
	o := newTmpOrg(t)
	o.m.ovOnTick()
	if !o.m.tmp.reading {
		t.Fatal("the tick starts no read")
	}
	if o.m.tmpCmd() != nil {
		t.Error("a second read while one runs")
	}
	o.m.tmp.reading = false
	if o.m.tmpCmd() != nil {
		t.Error("a second read at once")
	}
	o.now = o.now.Add(5 * time.Second)
	if o.m.tmpCmd() == nil {
		t.Error("no read after 5 s")
	}
}

func TestSnapshotSaysTmpIsFull(t *testing.T) {
	m, _, _ := overviewTest(t)
	withSlots(t, m, &fakeSlots{status: statusJSON, order: `{}`})
	m.TmpDir = "/faked/tmp"
	m.statTmp = func(string) (fsUse, error) { return inodes(81), nil }
	if s := m.Snapshot(); !strings.Contains(s, "/tmp: 81% full") {
		t.Errorf("snapshot:\n%s", s)
	}
	m.statTmp = func(string) (fsUse, error) { return inodes(12), nil }
	m.tmp = tmpFull{}
	if s := m.Snapshot(); !strings.Contains(s, "/tmp: 12% full") {
		t.Errorf("snapshot below 80%%:\n%s", s)
	}
}

func TestTmpCountsTheUserQuotaWhenItIsFuller(t *testing.T) {
	o := newTmpOrg(t)
	// the file system at 79% of its space, the user's quota of 80% of it full
	o.use = fsUse{files: 100, ffree: 100, blocks: 100, bfree: 21, bavail: 21,
		quota: quotaUse{inodes: 10, inodeLimit: 100, space: 800, spaceLimit: 800}}
	got := o.later(time.Minute)
	want := "from tingfinn: /faked/tmp is 100% full: your user quota on it (inodes 10%, space 100%; the whole file system: inodes 0%, space 79%); "
	if len(got) != 1 || !strings.Contains(got[0], want) {
		t.Fatalf("mails %q, want %q", got, want)
	}
	if card := o.card(); !strings.Contains(ansi.Strip(card), "100%") {
		t.Errorf("card %q", card)
	}

	// inodes count too; a quota emptier than the file system is not named
	o = newTmpOrg(t)
	o.use = inodes(10)
	o.use.quota = quotaUse{inodes: 9, inodeLimit: 10}
	if got := o.later(time.Minute); len(got) != 1 || !strings.Contains(got[0], "is 90% full: your user quota on it (inodes 90%, space 0%;") {
		t.Errorf("quota inodes: %q", got)
	}
	o = newTmpOrg(t)
	o.use = inodes(85)
	o.use.quota = quotaUse{space: 1, spaceLimit: 10}
	if got := o.later(time.Minute); len(got) != 1 || !strings.Contains(got[0], "is 85% full (inodes 85%, space 0%)") {
		t.Errorf("file system fuller: %q", got)
	}
	// no limit: nothing to count
	o = newTmpOrg(t)
	o.use.quota = quotaUse{inodes: 1000, space: 1000}
	if got := o.later(time.Minute); len(got) != 0 || !strings.Contains(ansi.Strip(o.card()), " 10%") {
		t.Errorf("no limit: %q, card %q", got, o.card())
	}
}

func TestTmpGroupAgeIsItsOldestWhateverTheListingOrder(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	got := groupList([]entryUse{{name: "run-1111", mod: now.Add(-time.Minute)}, {name: "run-2222", mod: now.Add(-3 * time.Hour)}}, now, nil)
	if want := "run-* ×2 (0 B, 0 files, oldest 3 h)"; !strings.Contains(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// The real readers, on a small directory of the test's own.
func TestTheRealTmpReaders(t *testing.T) {
	m := New(nil, "o/r", "", "")
	dir := t.TempDir()
	for _, n := range []string{"a", "b"} {
		if err := os.WriteFile(filepath.Join(dir, n), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(dir, "sub", "deep"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "sub", "deep", "f"), make([]byte, 10000), 0o600); err != nil {
		t.Fatal(err)
	}
	// a link out of the entry is not followed
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "big"), make([]byte, 1<<20), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "sub", "link")); err != nil {
		t.Fatal(err)
	}
	got := map[string]entryUse{}
	entries, err := m.measureTmp(dir, nil)
	for _, e := range entries {
		got[e.name] = e
	}
	// sub: itself, deep, deep/f and the link
	if err != nil || len(got) != 3 || got["a"].files != 1 || got["sub"].files != 4 || got["sub"].bytes < 8192 || got["sub"].bytes > 1<<19 || got["a"].mod.IsZero() {
		t.Errorf("measured %+v, %v", got, err)
	}
	if only, _ := m.measureTmp(dir, func(n string) bool { return n == "b" }); len(only) != 1 || only[0].name != "b" {
		t.Errorf("only b: %+v", only)
	}
	if _, err := m.measureTmp(filepath.Join(dir, "gone"), nil); err == nil {
		t.Error("a missing directory is listed")
	}
	if u, err := m.statTmp(dir); err != nil && !errors.Is(err, errors.ErrUnsupported) || err == nil && u.blocks == 0 {
		t.Errorf("stat = %+v, %v", u, err)
	}
	if _, err := m.statTmp(filepath.Join(dir, "gone")); err == nil {
		t.Error("a missing directory is read")
	}
}

// A board started from a session's shell has that session's folder as TMPDIR, which is on disk.
func TestBoardInASessionReadsTmp(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("XDG_CACHE_HOME", cache)
	for _, c := range []struct{ tmpdir, want string }{
		{filepath.Join(cache, "pibbi", "tmp", "abc123"), "/tmp"},
		{"/faked/tmp", "/faked/tmp"},
		{"", "/tmp"},
	} {
		t.Setenv("TMPDIR", c.tmpdir)
		if got := MachineTmp(); got != c.want {
			t.Errorf("TMPDIR %q: %q, want %q", c.tmpdir, got, c.want)
		}
	}
}
