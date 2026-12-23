package dash

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// Another user's file cannot be made without a second user, so the run goes by
// another user number instead: then every file here is another's.
func TestTmpCleanKeepsAnotherUsersFiles(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 30 * 24 * time.Hour
	entry := o.file(o.entry("theirs", "f"), "x")
	cached := o.file(o.cached("pibbi", "shared", "jiti", "f"), "x")
	o.c.uid = os.Getuid() + 1
	if l := line(o.run("-n"), o.entry("theirs")); !strings.Contains(l, "keep ") || !strings.Contains(l, "another user's file") {
		t.Errorf("%q", l)
	}
	o.run()
	o.there(entry, true)
	o.there(cached, true)
}

func TestTmpCleanRefusesWhatItCannotWorkWith(t *testing.T) {
	o := newCleanOrg(t)
	old := o.file(o.entry("old"), "")
	fails := func(why, want string, set func(*Commands), args ...string) {
		t.Helper()
		c := o.c
		set(&c)
		if out, err := c.Run(context.Background(), append([]string{"tmp-clean"}, args...)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %q, %v", why, out, err)
		}
		o.there(old, true)
	}
	fails("an argument", "unexpected", func(*Commands) {}, "/tmp/elsewhere")
	fails("a root that is not there", "no such file", func(c *Commands) { c.TmpRoot += "-gone" })
	// a /proc that shows this process and nothing of what it uses
	proc := filepath.Dir(filepath.Dir(o.file(filepath.Join(t.TempDir(), "self", "stat"), "")))
	fails("half a /proc", "removed nothing", func(c *Commands) { c.proc = proc })
	blocked := t.TempDir()
	o.file(filepath.Join(blocked, "pibbi"), "")
	fails("no place for the lock", "removed nothing", func(c *Commands) { c.CacheDir = blocked })
	if err := os.MkdirAll(filepath.Join(blocked, "lock", "pibbi", cleanLock), 0o700); err != nil {
		t.Fatal(err)
	}
	fails("a lock that cannot be opened", "removed nothing", func(c *Commands) { c.CacheDir = filepath.Join(blocked, "lock") })
}

func TestTmpCleanCorners(t *testing.T) {
	o := newCleanOrg(t)
	// read-only directories, as a module cache has them, go too
	ro := filepath.Dir(o.file(o.entry("modules", "m", "f"), "x"))
	if err := os.Chmod(ro, 0o500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(ro, 0o700)
	o.file(o.entry("empty", "a.pid"), "")
	shut := filepath.Dir(o.file(o.entry("shut", "f"), "x"))
	if err := os.Chmod(shut, 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(shut, 0o700)
	// a relative TMPDIR is taken from the process's working directory
	o.file(o.entry("relative", "f"), "x")
	o.hold(o.tmp, []string{"TMPDIR=relative"}, "")
	log := o.file(o.cached("pibbi", cleanLog), strings.Repeat("x", 1<<20+1))
	o.run()
	o.there(o.entry("modules"), false)
	o.there(o.entry("empty"), false)
	o.there(shut, true)
	o.there(o.entry("relative"), true)
	o.there(log+".old", true)
}

func TestTmpCleanReportsACacheFileItCannotRemove(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 8 * 24 * time.Hour
	stuck := o.file(filepath.Join(sharedCaches(o.cache), "jiti", "stuck"), "x")
	o.c.unlink = func(int, string, int) error { return unix.EBUSY }
	out, err := o.c.Run(context.Background(), []string{"tmp-clean"})
	if err == nil || !strings.Contains(line(out, filepath.Dir(stuck)), "could not remove") {
		t.Errorf("%q, %v", out, err)
	}
	// a dry run says what it cannot look into
	if err := os.RemoveAll(sharedCaches(o.cache)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(o.tmp, sharedCaches(o.cache)); err != nil {
		t.Fatal(err)
	}
	out, err = o.c.Run(context.Background(), []string{"tmp-clean", "-n"})
	if err == nil || !strings.Contains(line(out, sharedCaches(o.cache)), "could not remove") {
		t.Errorf("dry: %q, %v", out, err)
	}
}
