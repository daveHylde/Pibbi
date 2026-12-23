package dash

// tmp-clean on session folders and shared caches under a made-up cache
// directory, its 80% limits, its one run at a time and its failures.

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// folder makes a session folder owned by the process pid.
func (o *cleanOrg) folder(name string, pid int, started string) string {
	o.t.Helper()
	dir := o.cached("pibbi", "tmp", name)
	o.file(dir+"/work/f", "x")
	o.owner(dir, pid, started)
	return dir
}

func (o *cleanOrg) owner(dir string, pid int, started string) {
	o.t.Helper()
	b, err := json.Marshal(sessionTmp{Session: "s", PID: pid, Started: started})
	if err != nil {
		o.t.Fatal(err)
	}
	o.file(dir+"/.owner.json", string(b))
}

// cached is path in the cache directory.
func (o *cleanOrg) cached(path ...string) string {
	return strings.Join(append([]string{o.cache}, path...), "/")
}

// gone is the number of a process that has ended.
func gone(t *testing.T) int {
	t.Helper()
	cmd := exec.Command("true")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	return cmd.Process.Pid
}

func TestTmpCleanRemovesAnEndedSessionsFolderADayAfterItsEnd(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 100 * time.Hour // old files say nothing about when the session ended
	running := o.folder("live00", os.Getpid(), startedAt(os.Getpid()))
	dead := o.folder("dead00", gone(t), "1")
	reused := o.folder("reused", os.Getpid(), "1")
	back := o.folder("back00", gone(t), "1")

	out := o.run("-n")
	if l := line(out, dead); !strings.HasPrefix(l, "keep ") || !strings.Contains(l, "session ended 0 min ago (limit 24 h)") {
		t.Errorf("dry run before the end was seen: %q", out)
	}
	if l := line(out, running); !strings.Contains(l, "its session runs") {
		t.Errorf("running: %q", out)
	}
	o.there(dead+"/.ended", false)

	o.run() // sees them ended
	o.ahead += 23 * time.Hour
	if l := line(o.run("-n"), dead); !strings.Contains(l, "session ended 23 h ago (limit 24 h)") {
		t.Errorf("after 23 h: %q", l)
	}
	// a resumed session takes its folder again, which voids the end that was seen
	o.owner(back, os.Getpid(), startedAt(os.Getpid()))
	o.run()
	o.owner(back, gone(t), "2")
	o.ahead += 2 * time.Hour
	out = o.run()
	o.there(dead, false)
	o.there(reused, false)
	o.there(running, true)
	o.there(back, true)
	if l := line(out, dead); !strings.Contains(l, "removed") || !strings.Contains(l, "session ended 25 h ago (limit 24 h)") {
		t.Errorf("removal: %q", out)
	}
}

func TestTmpCleanKeepsAnEndedFolderInUse(t *testing.T) {
	o := newCleanOrg(t)
	dir := o.folder("train0", gone(t), "1")
	o.run()
	// a merge train that outlived its session
	o.hold(t.TempDir(), []string{"TMPDIR=" + dir}, "")
	o.ahead += 30 * time.Hour
	if l := line(o.run("-n"), dir); !strings.Contains(l, "in use: a TMPDIR") {
		t.Errorf("%q", l)
	}
	o.run()
	o.there(dir, true)
}

func TestTmpCleanTreatsAFolderWithoutARecordByItsLastChange(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 23 * time.Hour
	none := o.cached("pibbi", "tmp", "none00")
	o.file(none+"/f", "x")
	o.run()
	o.there(none, true)
	o.ahead = 25 * time.Hour
	out := o.run()
	o.there(none, false)
	if l := line(out, none); !strings.Contains(l, "unchanged for 25 h (limit 24 h)") {
		t.Errorf("%q", out)
	}
}

func TestTmpCleanKeepsAFolderWhoseRecordCannotBeRead(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 30 * 24 * time.Hour
	folders := map[string]string{}
	for name, record := range map[string]string{"empty0": "", "broken": "{", "nopid0": `{"session":"s"}`} {
		folders[name] = o.cached("pibbi", "tmp", name)
		o.file(folders[name]+"/.owner.json", record)
	}
	// there, and not the user's to read
	folders["shut00"] = o.folder("shut00", gone(t), "1")
	if err := os.Chmod(folders["shut00"]+"/.owner.json", 0); err != nil {
		t.Fatal(err)
	}
	// a link is not followed, so what it leads to is not this folder's record
	folders["linked"] = o.folder("linked", gone(t), "1")
	away := o.file(t.TempDir()+"/record", `{"session":"s","pid":1,"started":"0"}`)
	if err := os.Remove(folders["linked"] + "/.owner.json"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(away, folders["linked"]+"/.owner.json"); err != nil {
		t.Fatal(err)
	}
	o.run()
	o.ahead += 30 * time.Hour
	o.run()
	for name, dir := range folders {
		if name == "shut00" && os.Getuid() == 0 {
			continue // root reads it
		}
		o.there(dir, true)
		if l := line(o.run("-n"), dir); !strings.HasPrefix(l, "keep ") || !strings.Contains(l, "cannot be checked: its owner record") {
			t.Errorf("%s: %q", name, l)
		}
	}
}

func TestTmpCleanKeepsAFolderResumedWhileItIsWalked(t *testing.T) {
	o := newCleanOrg(t)
	dir := o.folder("back00", gone(t), "1")
	o.run() // sees it ended
	o.ahead += 25 * time.Hour
	walks := 0
	o.c.walked = func(path string) {
		// the second walk is the one right before the removal
		if path == dir {
			if walks++; walks == 2 {
				o.owner(dir, os.Getpid(), startedAt(os.Getpid()))
			}
		}
	}
	o.run()
	if walks != 2 {
		t.Fatalf("walked %d times", walks)
	}
	o.there(dir+"/work/f", true)
}

// A made-up /proc says what the run can read of the sessions' processes.
func TestTmpCleanEndsOnlyASessionWhoseProcessIsKnownToBeGone(t *testing.T) {
	o := newCleanOrg(t)
	proc := t.TempDir()
	for _, f := range []string{"net/unix", "mountinfo"} {
		o.file(filepath.Join(proc, "self", f), "")
	}
	o.file(filepath.Join(proc, "locks"), "")
	o.file(filepath.Join(proc, "self", "stat"), "1 (self) S"+strings.Repeat(" 7", 30))
	stat := func(pid int) string { return filepath.Join(proc, strconv.Itoa(pid), "stat") }
	line := func(state, started string) string {
		return "1 (a) b) " + state + strings.Repeat(" 7", 18) + " " + started + " 7 7\n"
	}
	// a stat that is there and fails to read
	if err := os.MkdirAll(stat(11), 0o700); err != nil {
		t.Fatal(err)
	}
	o.file(stat(12), "12 (cut off) S 1")
	o.file(stat(13), line("S", "500"))
	o.file(stat(14), line("Z", "500"))
	o.file(stat(15), line("S", "600"))
	keep := map[string]bool{"unread": true, "cutoff": true, "runs00": true, "zombie": false, "reused": false, "gone00": false}
	dirs := map[string]string{}
	for i, name := range []string{"unread", "cutoff", "runs00", "zombie", "reused", "gone00"} {
		dirs[name] = o.folder(name, 11+i, "500")
	}
	o.c.proc = proc
	o.run()
	o.ahead += 25 * time.Hour
	o.run()
	for name, want := range keep {
		o.there(dirs[name], want)
	}
}

func TestTmpCleanFromEightyPercentBothLimitsAreAnHour(t *testing.T) {
	for name, use := range map[string]fsUse{
		"inodes": inodes(80),
		"space":  {files: 100, ffree: 100, blocks: 100, bfree: 20, bavail: 20},
		"quota":  {quota: quotaUse{space: 8, spaceLimit: 10}},
	} {
		t.Run(name, func(t *testing.T) {
			o := newCleanOrg(t)
			o.ahead = 2 * time.Hour
			var asked string
			o.c.statTmp = func(dir string) (fsUse, error) { asked = dir; return use, nil }
			old := o.file(o.entry("old"), "")
			dir := o.folder("dead00", gone(t), "1")
			o.run()
			o.there(old, false)
			o.there(dir, true)
			o.ahead += 61 * time.Minute
			out := o.run()
			o.there(dir, false)
			if !strings.Contains(line(out, dir), "(limit 1 h)") || asked != o.tmp {
				t.Errorf("%q, read %q", out, asked)
			}
		})
	}
}

func TestTmpCleanRunsOneAtATime(t *testing.T) {
	o := newCleanOrg(t)
	old := o.file(o.entry("a"), "")
	o.file(o.entry("b"), "")
	var second string
	var err error
	o.c.unlink = func(fd int, name string, flags int) error {
		if second == "" {
			c := o.c
			c.unlink = nil
			second, err = c.Run(context.Background(), []string{"tmp-clean"})
			o.there(o.entry("b"), true)
		}
		return unix.Unlinkat(fd, name, flags)
	}
	o.run()
	if err != nil || second != "tmp-clean: another run is going" {
		t.Errorf("second run: %q, %v", second, err)
	}
	o.there(old, false)
	o.there(o.entry("b"), false)
}

func TestTmpCleanReportsAPartlyFailedRemoval(t *testing.T) {
	o := newCleanOrg(t)
	o.file(o.entry("a", "stuck"), "")
	free := o.file(o.entry("a", "z"), "")
	b := o.file(o.entry("b"), "")
	o.c.unlink = func(fd int, name string, flags int) error {
		if name == "stuck" {
			return unix.EBUSY
		}
		return unix.Unlinkat(fd, name, flags)
	}
	out, err := o.c.Run(context.Background(), []string{"tmp-clean"})
	if !errors.Is(err, unix.EBUSY) || !strings.Contains(line(out, o.entry("a")), "could not remove") {
		t.Errorf("%q, %v", out, err)
	}
	o.there(free, false)
	o.there(b, false)
}

// Entries swapped for links while they are removed lead nowhere else.
func TestTmpCleanFollowsNoLinkSwappedIn(t *testing.T) {
	o := newCleanOrg(t)
	outside := t.TempDir()
	kept := o.file(outside+"/deep/f", "x")
	o.file(o.entry("a", "1"), "")
	o.file(o.entry("a", "sub", "f"), "")
	o.file(o.entry("b", "f"), "")
	swapped := false
	o.c.unlink = func(fd int, name string, flags int) error {
		if !swapped {
			swapped = true
			for _, p := range []string{o.entry("a", "sub"), o.entry("b")} {
				if err := os.Rename(p, outside+"/moved-"+filepath.Base(p)); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(outside+"/deep", p); err != nil {
					t.Fatal(err)
				}
			}
		}
		return unix.Unlinkat(fd, name, flags)
	}
	o.c.Run(context.Background(), []string{"tmp-clean"})
	if !swapped {
		t.Fatal("nothing was swapped")
	}
	o.there(kept, true)
	o.there(o.entry("a"), false)
}

func TestTmpCleanRemovesSharedCacheFilesUnusedForAWeek(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 8 * 24 * time.Hour
	shared := func(path ...string) string {
		return o.cached(append([]string{"pibbi", "shared"}, path...)...)
	}
	old := o.file(shared("node-compile-cache", "v1", "old"), "xx")
	// read, or changed, a day ago
	read := o.file(shared("jiti", "read.js"), "x")
	o.times(read, 24*time.Hour, 30*24*time.Hour)
	written := o.file(shared("jiti", "written.js"), "x")
	o.times(written, 30*24*time.Hour, 24*time.Hour)
	held := o.file(shared("nx-native-cache", "held.node"), "x")
	o.hold(t.TempDir(), []string{"F=" + held}, `exec 3<"$F"`)

	dry := o.run("-n")
	o.there(old, true)
	if l := line(dry, shared("node-compile-cache")); !strings.HasPrefix(l, "remove ") || !strings.Contains(l, "1 files unused for 7 d") {
		t.Errorf("dry run %q", dry)
	}
	out := o.run()
	o.there(old, false)
	o.there(read, true)
	o.there(written, true)
	o.there(held, true)
	o.there(shared("node-compile-cache", "v1"), true)
	if l := line(out, shared("node-compile-cache")); !strings.Contains(l, "removed") {
		t.Errorf("%q", out)
	}
	o.ahead += 24 * time.Hour * 8
	o.run()
	o.there(read, false)
	o.there(shared("jiti"), true)
}

func TestTmpCleanFollowsNoLinkToTheCaches(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 8 * 24 * time.Hour
	outside := t.TempDir()
	kept := o.file(outside+"/jiti/f", "x")
	o.file(o.cached("pibbi", "keep"), "")
	for _, d := range []string{"shared", "tmp"} {
		if err := os.Symlink(outside, o.cached("pibbi", d)); err != nil {
			t.Fatal(err)
		}
	}
	out, err := o.c.Run(context.Background(), []string{"tmp-clean"})
	if err == nil || !strings.Contains(err.Error(), "could not be removed") {
		t.Errorf("%q, %v", out, err)
	}
	o.there(kept, true)
}

// times sets path's access and modification times to these ages.
func (o *cleanOrg) times(path string, atime, mtime time.Duration) {
	o.t.Helper()
	if err := os.Chtimes(path, o.c.Now().Add(-atime), o.c.Now().Add(-mtime)); err != nil {
		o.t.Fatal(err)
	}
}
