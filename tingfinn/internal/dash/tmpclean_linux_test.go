package dash

// tmp-clean on made-up roots under t.TempDir(), with a fake clock. Nothing here
// names, reads or cleans the real /tmp or cache directory.

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// cleanOrg is a made-up temp directory and cache directory. Its clock is ahead
// of the real one: a change time cannot be set back.
type cleanOrg struct {
	t          *testing.T
	tmp, cache string
	ahead      time.Duration
	settings   string // of the made-up agent directory
	c          Commands
}

func newCleanOrg(t *testing.T) *cleanOrg {
	root := t.TempDir()
	o := &cleanOrg{t: t, tmp: filepath.Join(root, "tmp"), cache: filepath.Join(root, "cache"), ahead: 7 * time.Hour}
	for _, d := range []string{o.tmp, o.cache} {
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	agent := filepath.Join(root, "agent")
	t.Setenv("PI_CODING_AGENT_DIR", agent)
	o.settings = o.file(filepath.Join(agent, "settings.json"), `{"pibbi":{"tmpClean":true}}`)
	o.c = Commands{TmpRoot: o.tmp, CacheDir: o.cache, Now: func() time.Time { return time.Now().Add(o.ahead) },
		statTmp: func(string) (fsUse, error) { return inodes(10), nil }}
	return o
}

// file writes path and its directories.
func (o *cleanOrg) file(path, content string) string {
	o.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		o.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		o.t.Fatal(err)
	}
	return path
}

// entry is path in the temp directory.
func (o *cleanOrg) entry(path ...string) string {
	return filepath.Join(append([]string{o.tmp}, path...)...)
}

func (o *cleanOrg) run(args ...string) string {
	o.t.Helper()
	out, err := o.c.Run(context.Background(), append([]string{"tmp-clean"}, args...))
	if err != nil {
		o.t.Fatalf("tmp-clean %v: %v\n%s", args, err, out)
	}
	return out
}

func (o *cleanOrg) there(path string, want bool) {
	o.t.Helper()
	if _, err := os.Lstat(path); (err == nil) != want {
		o.t.Errorf("%s there = %v, want %v", path, err == nil, want)
	}
}

// touched sets path's modification time to age before the fake now.
func (o *cleanOrg) touched(path string, age time.Duration) {
	o.t.Helper()
	at := o.c.Now().Add(-age)
	if err := os.Chtimes(path, at, at); err != nil {
		o.t.Fatal(err)
	}
}

// line is out's line about path.
func line(out, path string) string {
	for _, l := range strings.Split(out, "\n") {
		if strings.Contains(l+" ", " "+path+" ") {
			return l
		}
	}
	return ""
}

func TestTmpCleanNeedsItsRoots(t *testing.T) {
	o := newCleanOrg(t)
	old := o.file(o.entry("old"), "")
	for _, bad := range []string{"", "relative/tmp", "/", "//", "/.."} {
		for _, set := range []func(*Commands){
			func(c *Commands) { c.TmpRoot = bad },
			func(c *Commands) { c.CacheDir = bad },
		} {
			c := o.c
			// a fallback to a real root would still find no processes to read, and remove nothing
			c.proc = filepath.Join(o.cache, "no-proc")
			set(&c)
			for _, args := range [][]string{{"tmp-clean", "-n"}, {"tmp-clean"}} {
				if out, err := c.Run(context.Background(), args); err == nil || !strings.Contains(err.Error(), "needs an absolute directory") {
					t.Errorf("root %q: %q, %v", bad, out, err)
				}
			}
		}
	}
	// a link to / is / too
	link := filepath.Join(o.cache, "slash")
	if err := os.Symlink("/", link); err != nil {
		t.Fatal(err)
	}
	c := o.c
	c.TmpRoot, c.proc = link, filepath.Join(o.cache, "no-proc")
	if _, err := c.Run(context.Background(), []string{"tmp-clean"}); err == nil || !strings.Contains(err.Error(), "needs an absolute directory") {
		t.Errorf("link to /: %v", err)
	}
	o.there(old, true)
	if !IsCommand("tmp-clean") {
		t.Error("tmp-clean is no command")
	}
	if _, err := o.c.Run(context.Background(), []string{"tmp-clean", "--force"}); err == nil {
		t.Error("an unknown flag is accepted")
	}
}

func TestTmpCleanRemovesNothingWithoutProc(t *testing.T) {
	o := newCleanOrg(t)
	old := o.file(o.entry("old"), "")
	o.c.proc = filepath.Join(o.cache, "no-proc")
	out, err := o.c.Run(context.Background(), []string{"tmp-clean"})
	if err == nil || !strings.Contains(err.Error(), "removed nothing") {
		t.Errorf("without /proc: %q, %v", out, err)
	}
	o.there(old, true)
}

func TestTmpCleanRemovesWhatIsUnchangedForSixHours(t *testing.T) {
	o := newCleanOrg(t)
	o.ahead = 5 * time.Hour
	o.file(o.entry("leak-1", "a", "b"), "x")
	if out := o.run(); out != "tmp-clean: nothing to remove" {
		t.Errorf("after 5 h: %q", out)
	}
	o.there(o.entry("leak-1"), true)

	o.ahead = 7 * time.Hour
	o.file(o.entry("any name at all.txt"), "x")
	// one young file deep in it keeps the whole entry
	o.touched(o.file(o.entry("busy", "a", "new"), "x"), 10*time.Minute)
	out := o.run()
	o.there(o.entry("leak-1"), false)
	o.there(o.entry("any name at all.txt"), false)
	o.there(o.entry("busy"), true)
	for _, p := range []string{o.entry("leak-1"), o.entry("any name at all.txt")} {
		if l := line(out, p); !strings.Contains(l, "removed") || !strings.Contains(l, "unchanged for 7 h (limit 6 h)") {
			t.Errorf("no line for %s in %q", p, out)
		}
	}
	log, err := os.ReadFile(filepath.Join(o.cache, "pibbi", "tmp-clean.log"))
	if err != nil || !strings.Contains(line(string(log), o.entry("leak-1")), "removed") {
		t.Errorf("log %q, %v", log, err)
	}
}

func TestTmpCleanDryRunRemovesNothing(t *testing.T) {
	o := newCleanOrg(t)
	old := o.file(o.entry("old", "f"), strings.Repeat("x", 5000))
	young := o.file(o.entry("young"), "")
	o.touched(young, 90*time.Minute)
	for _, flag := range []string{"-n", "--dry-run"} {
		out := o.run(flag)
		o.there(old, true)
		if l := line(out, o.entry("old")); !strings.HasPrefix(l, "remove ") || !strings.Contains(l, "KiB") || !strings.Contains(l, "7 h") || !strings.Contains(l, "unchanged for 7 h (limit 6 h)") {
			t.Errorf("%s: %q", flag, out)
		}
		// a young file's change time is real, so only the mtime that was set counts
		if l := line(out, young); !strings.HasPrefix(l, "keep ") || !strings.Contains(l, "changed 1 h ago (limit 6 h)") {
			t.Errorf("%s: %q", flag, out)
		}
		if !strings.Contains(out, "dry run: 1 would be removed, 1 stay (1 changed within the limit)") {
			t.Errorf("%s: %q", flag, out)
		}
	}
	entries, _ := os.ReadDir(o.cache)
	if len(entries) != 0 {
		t.Errorf("a dry run made %v", entries)
	}
}
