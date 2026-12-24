package dash

// Where the temp space watch keeps its state, which board acts, and what its
// mails say at the edges. All folders are made up.

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The board looks where a session writes its state (extensions/session-state.ts)
// and its folder (under the cache directory), or it would not know a session.
func TestWatchTempLooksWhereSessionsWrite(t *testing.T) {
	cache, state := t.TempDir(), t.TempDir()
	t.Setenv("XDG_CACHE_HOME", cache)
	t.Setenv("HOME", t.TempDir())
	o := newOrg(t)
	t.Setenv("XDG_STATE_HOME", state)
	o.m.WatchTemp()
	if cacheDir, err := os.UserCacheDir(); err != nil || cacheDir != cache {
		t.Skipf("the cache directory is not XDG_CACHE_HOME here: %q, %v", cacheDir, err)
	}
	for what, c := range map[string][2]string{
		"its own state":   {o.m.tmpState, filepath.Join(state, "herr-nilsson", "tmp-watch")},
		"session folders": {o.m.sessionRoot, filepath.Join(cache, "pibbi", "tmp")},
		"session states":  {o.m.sessionStates, filepath.Join(state, "pibbi", "sessions")},
	} {
		if c[0] != c[1] {
			t.Errorf("%s: %q, want %q", what, c[0], c[1])
		}
	}
}

// Only a watching board acts, and none acts beside another when it cannot tell
// whether there is one: its state folder cannot be made.
func TestABoardThatMayNotLeadNeitherMailsNorStops(t *testing.T) {
	for name, set := range map[string]func(*runOrg){
		"not watching": func(o *runOrg) { o.m.Watch = false },
		"its state folder cannot be made": func(o *runOrg) {
			f := filepath.Join(o.t.TempDir(), "file")
			if err := os.WriteFile(f, nil, 0o600); err != nil {
				o.t.Fatal(err)
			}
			o.m.tmpState = filepath.Join(f, "tmp-watch")
		},
	} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			set(o)
			o.pct = 96
			if got := o.write(time.Minute, 5*time.Second); len(got) != 0 {
				t.Errorf("mails %q", got)
			}
			o.stopped()
			if o.m.leads() {
				t.Error("it leads")
			}
		})
	}
}

// The session folders' root comes with the first session: until then the disk
// is that of the nearest folder there is, and no folder takes any of it.
func TestADiskIsReadBeforeThereAreSessionFolders(t *testing.T) {
	o := newTmpOrg(t)
	o.root = filepath.Join(t.TempDir(), "pibbi", "tmp")
	o.m.sessionRoot = o.root
	stat := o.m.statTmp
	o.m.statTmp = func(dir string) (fsUse, error) {
		if dir == o.root || dir == filepath.Dir(o.root) {
			return fsUse{}, fs.ErrNotExist
		}
		return stat(dir)
	}
	o.disk = freeDisk(49)
	all := strings.Join(append(o.later(time.Minute), o.later(time.Minute)...), "")
	want := "the disk with the session folders (" + o.root + ") has 49.0 GB free; no session folder takes any of it"
	if !strings.Contains(all, want) {
		t.Errorf("mails %q\nlack %q", all, want)
	}
}

func TestEntriesDaysOldAreSaidInDays(t *testing.T) {
	now := time.Date(2026, 1, 10, 0, 0, 0, 0, time.UTC)
	for age, want := range map[time.Duration]string{47 * time.Hour: "oldest 47 h", 72 * time.Hour: "oldest 3 d"} {
		got := groupList([]entryUse{{name: "a", mod: now.Add(-age)}}, now, nil)
		if !strings.Contains(got, want) {
			t.Errorf("%s: %q lacks %q", age, got, want)
		}
	}
}

// What cannot be read in an entry is left out; the rest of it still counts.
func TestAFolderThatCannotBeReadIsLeftOutOfTheCount(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root reads every folder")
	}
	dir := t.TempDir()
	locked := filepath.Join(dir, "job", "locked")
	if err := os.MkdirAll(locked, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{filepath.Join(locked, "hidden"), filepath.Join(dir, "job", "seen")} {
		if err := os.WriteFile(f, make([]byte, 1<<16), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(locked, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(locked, 0o700) })
	got, err := measureDir(dir, nil)
	// job, job/locked and job/seen; not what is inside locked
	if err != nil || len(got) != 1 || got[0].files != 3 || got[0].bytes < 1<<16 || got[0].bytes >= 2<<16 {
		t.Errorf("%+v, %v", got, err)
	}
}
