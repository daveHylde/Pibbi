package train

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fake writes a merge-train.sh stand-in that logs each run's arguments to
// runs, then runs body.
func fake(t *testing.T, body string) (cfg Config, runs string) {
	t.Helper()
	d := t.TempDir()
	runs = filepath.Join(d, "runs")
	script := filepath.Join(d, "merge-train.sh")
	src := "#!/usr/bin/env bash\necho \"$*\" >>" + runs + "\nn=$(wc -l <" + runs + ")\n" + body + "\n"
	if err := os.WriteFile(script, []byte(src), 0o755); err != nil {
		t.Fatal(err)
	}
	return Config{Script: script, Notify: "lille-gubben-r", Dir: d, Log: filepath.Join(d, "train.log"), Retry: 10 * time.Millisecond}, runs
}

func supervise(t *testing.T, cfg Config) []string {
	t.Helper()
	cx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var said []string
	Supervise(cx, cfg, func(s string) { said = append(said, s) })
	if cx.Err() != nil {
		t.Fatal("Supervise did not return")
	}
	return said
}

func TestRestartsAnEarlyExitAndStopsOnItsHours(t *testing.T) {
	cfg, runs := fake(t, `[ "$n" -lt 3 ] && exit 1; exit 0`)
	said := supervise(t, cfg)
	if got := strings.Count(mustRead(t, runs), "--notify lille-gubben-r"); got != 3 {
		t.Errorf("runs = %d, want 3 (two early exits restarted, then its own stop)", got)
	}
	if len(said) != 3 || !strings.Contains(said[0], "restarting") || !strings.Contains(said[2], "stopped") {
		t.Errorf("reports = %q", said)
	}
}

func TestWaitsWhileAnotherTrainHoldsTheLock(t *testing.T) {
	cfg, runs := fake(t, `[ "$n" -lt 3 ] && exit 3; exit 0`)
	said := supervise(t, cfg)
	if got := len(strings.Split(strings.TrimSpace(mustRead(t, runs)), "\n")); got != 3 {
		t.Errorf("runs = %d, want 3", got)
	}
	if len(said) != 2 || !strings.Contains(said[0], "another") {
		t.Errorf("reports = %q, want one 'another train' note, then the stop", said)
	}
}

func TestGivesUpOnAUsageErrorAfterThreeTries(t *testing.T) {
	cfg, runs := fake(t, `exit 2`)
	said := supervise(t, cfg)
	if got := len(strings.Split(strings.TrimSpace(mustRead(t, runs)), "\n")); got != refusals {
		t.Errorf("runs = %d, want %d", got, refusals)
	}
	if len(said) != 1 || !strings.Contains(said[0], "train.log") {
		t.Errorf("reports = %q, want one pointing at the log", said)
	}
}

func TestCancelStopsTheTrainAndItsChildren(t *testing.T) {
	cfg, _ := fake(t, `trap 'echo exited >>`+"\"$0.trap\""+`' EXIT; sleep 30 & echo $! >"$0.sleep"; wait`)
	cx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { Supervise(cx, cfg, func(string) {}); close(done) }()
	sleepPid := cfg.Script + ".sleep"
	for i := 0; i < 200 && !exists(sleepPid); i++ {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Supervise did not return after cancel")
	}
	if mustRead(t, cfg.Script+".trap") != "exited\n" {
		t.Error("the train's EXIT trap did not run")
	}
	pid := strings.TrimSpace(mustRead(t, sleepPid))
	for i := 0; i < 100 && exists("/proc/"+pid); i++ { // reaped by init a moment later
		time.Sleep(10 * time.Millisecond)
	}
	if exists("/proc/" + pid) {
		t.Errorf("the train's child %s still runs", pid)
	}
}

func TestLogsToTheLogFile(t *testing.T) {
	cfg, _ := fake(t, `echo round one; exit 0`)
	supervise(t, cfg)
	if !strings.Contains(mustRead(t, cfg.Log), "round one") {
		t.Errorf("log = %q", mustRead(t, cfg.Log))
	}
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func mustRead(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// The dispatcher runs under the same supervision: its own arguments after
// --notify, and its own name in the notes.
func TestRunsAnotherScriptWithItsArgsAndName(t *testing.T) {
	cfg, runs := fake(t, `[ "$n" -lt 2 ] && exit 1; exit 2`)
	cfg.Name, cfg.Args = "dispatcher", []string{"--decisions", "d.json"}
	cfg.Notify = "herr-nilsson-r"
	said := supervise(t, cfg)
	if got := strings.TrimSpace(mustRead(t, runs)); !strings.HasPrefix(got, "--notify herr-nilsson-r --decisions d.json\n") {
		t.Errorf("runs = %q", got)
	}
	if len(said) < 2 || said[0] != "dispatcher exited (1); restarting" || !strings.HasPrefix(said[len(said)-1], "dispatcher refused to start") {
		t.Errorf("reports = %q", said)
	}
}

func TestSaysWhenTheScriptCannotStart(t *testing.T) {
	cfg, _ := fake(t, "exit 0")
	cfg.Name, cfg.Script = "dispatcher", filepath.Join(t.TempDir(), "missing.sh")
	if said := supervise(t, cfg); len(said) != 1 || !strings.HasPrefix(said[0], "dispatcher cannot start: ") {
		t.Errorf("reports = %q", said)
	}
}
