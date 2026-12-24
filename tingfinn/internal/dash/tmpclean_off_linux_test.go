package dash

// Deleting is off unless Pi's settings say pibbi.tmpClean: true. The settings
// are a made-up agent directory's.

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// offOrg is a made-up org with something of each kind to remove, its settings
// file holding settings; "" = no file.
func offOrg(t *testing.T, settings string) (*cleanOrg, []string) {
	o := newCleanOrg(t)
	o.ahead = 8 * 24 * time.Hour
	if err := os.Remove(o.settings); err != nil {
		t.Fatal(err)
	}
	if settings != "" {
		o.file(o.settings, settings)
	}
	return o, []string{
		o.file(o.entry("old", "f"), strings.Repeat("x", 5000)),
		o.folder("dead00", gone(t), "1") + "/.owner.json",
		o.file(o.cached("pibbi", "shared", "jiti", "f"), "x"),
	}
}

// left is that a run without -n removed and wrote nothing, and said why.
func (o *cleanOrg) left(there []string) {
	o.t.Helper()
	before := tree2(o.t, o.tmp, o.cache)
	out, err := o.c.Run(context.Background(), []string{"tmp-clean"})
	if err != nil {
		o.t.Errorf("off: %v", err)
	}
	for _, say := range []string{"deleting is off", `"pibbi": {"tmpClean": true}`, o.settings, "2 entries", "KiB", "-n lists them"} {
		if !strings.Contains(out, say) {
			o.t.Errorf("off: %q does not say %q", out, say)
		}
	}
	if strings.Contains(out, "\n") {
		o.t.Errorf("off: more than one line: %q", out)
	}
	for _, p := range there {
		o.there(p, true)
	}
	if after := tree2(o.t, o.tmp, o.cache); after != before {
		o.t.Errorf("off: something was written or removed:\n%s\nwas\n%s", after, before)
	}
}

// tree2 names everything under the roots.
func tree2(t *testing.T, roots ...string) string {
	var all []string
	for _, r := range roots {
		if err := filepath.WalkDir(r, func(p string, _ os.DirEntry, err error) error {
			all = append(all, p)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	return strings.Join(all, "\n")
}

func TestTmpCleanDeletesNothingUnlessSwitchedOn(t *testing.T) {
	for name, settings := range map[string]string{
		"no file": "", "not JSON": `{"pibbi":{"tmpClean":true}`, "nothing said": `{}`,
		"false": `{"pibbi":{"tmpClean":false}}`, "a string": `{"pibbi":{"tmpClean":"true"}}`,
		"a number": `{"pibbi":{"tmpClean":1}}`, "an object": `{"pibbi":{"tmpClean":{}}}`,
		"another spelling": `{"pibbi":{"TmpClean":true}}`, "another spelling of pibbi": `{"Pibbi":{"tmpClean":true}}`,
		"not in pibbi": `{"tmpClean":true}`, "pibbi no object": `{"pibbi":true}`,
	} {
		t.Run(name, func(t *testing.T) {
			o, there := offOrg(t, settings)
			o.left(there)
		})
	}
	t.Run("unreadable", func(t *testing.T) {
		o, there := offOrg(t, "")
		if err := os.Mkdir(o.settings, 0o700); err != nil {
			t.Fatal(err)
		}
		o.left(there)
	})
}

func TestTmpCleanListsTheSameOnAndOff(t *testing.T) {
	o, there := offOrg(t, "")
	before := tree2(t, o.tmp, o.cache)
	off := o.run("-n")
	if after := tree2(t, o.tmp, o.cache); after != before {
		t.Errorf("-n wrote: %s", after)
	}
	o.file(o.settings, `{"other":1,"pibbi":{"tmpClean":true}}`)
	o.ahead += time.Millisecond // the same ages
	if on := o.run("-n"); on != off {
		t.Errorf("-n differs:\n%s\noff:\n%s", on, off)
	}
	// switched on, the ended session's day counts from this first run
	folder := filepath.Dir(there[1])
	o.run()
	o.there(there[0], false)
	o.there(there[2], false)
	o.there(folder+"/.ended", true)
	o.there(filepath.Join(o.cache, "pibbi", "tmp-clean.log"), true)
}

// Without PI_CODING_AGENT_DIR the settings are those in ~/.pi/agent.
func TestTmpCleanReadsTheSettingsOfTheHomeDirectory(t *testing.T) {
	o := newCleanOrg(t)
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PI_CODING_AGENT_DIR", "")
	old := o.file(o.entry("old"), "x")
	o.run()
	o.there(old, true)
	o.file(filepath.Join(home, ".pi", "agent", "settings.json"), `{"pibbi":{"tmpClean":true}}`)
	o.run()
	o.there(old, false)
}
