package dash

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTheBoardStartsACleanFromEightyPercent(t *testing.T) {
	o := newTmpOrg(t)
	started := 0
	var fail error
	o.m.CleanTmp = func() error { started++; return fail }
	// switched off, the board starts none, and switching on tells at once
	agent := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agent)
	o.use = inodes(99)
	o.later(time.Minute)
	if started != 0 {
		t.Fatalf("switched off: started %d times", started)
	}
	if err := os.WriteFile(filepath.Join(agent, "settings.json"), []byte(`{"pibbi":{"tmpClean":true}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct {
		after time.Duration
		pct   uint64
		want  int
		why   string
	}{
		{time.Minute, 79, 0, "below"},
		{time.Minute, 80, 1, "at 80%"},
		{9 * time.Minute, 90, 1, "within 10 minutes"},
		{time.Minute, 90, 2, "after 10 minutes"},
		{10 * time.Minute, 50, 2, "below again"},
	} {
		o.use = inodes(step.pct)
		o.later(step.after)
		if started != step.want {
			t.Fatalf("%s: started %d times, want %d", step.why, started, step.want)
		}
	}
	// a run that cannot be started is said on the status line
	fail, o.use = errors.New("no binary"), inodes(99)
	o.later(time.Hour)
	if o.m.status != "tmp-clean could not be started: no binary" {
		t.Errorf("status %q", o.m.status)
	}
}

// The run is a process of its own that the board does not wait for.
func TestStartTmpCleanRunsTheBinary(t *testing.T) {
	dir := t.TempDir()
	bin, said := filepath.Join(dir, "tingfinn"), filepath.Join(dir, "said")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\nfor i in $(seq 500); do [ -e \""+said+".go\" ] && break; sleep 0.02; done\necho \"$@\" >\""+said+"\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := StartTmpClean(bin)(); err != nil {
		t.Fatal(err)
	}
	// it still waits to be let go, so the call did not wait for it
	if _, err := os.Stat(said); err == nil {
		t.Fatal("the run was waited for")
	}
	if err := os.WriteFile(said+".go", []byte("go\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if b, _ := os.ReadFile(said); string(b) == "tmp-clean\n" {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the binary did not run tmp-clean")
		}
	}
	if err := StartTmpClean(filepath.Join(dir, "gone"))(); err == nil {
		t.Error("a missing binary is started")
	}
}
