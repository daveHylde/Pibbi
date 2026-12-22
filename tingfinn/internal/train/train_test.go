package train

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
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
	return Config{Script: script, Notify: "herr-nilsson-r", Dir: d, Log: filepath.Join(d, "train.log"), Retry: 10 * time.Millisecond}, runs
}

// sup is a running Supervise: what it said and the down states it reported.
type sup struct {
	mu   sync.Mutex
	said []string
	down []Down
}

func (s *sup) notes() []string { s.mu.Lock(); defer s.mu.Unlock(); return slices.Clone(s.said) }
func (s *sup) downs() []Down   { s.mu.Lock(); defer s.mu.Unlock(); return slices.Clone(s.down) }

// supervise runs Supervise until done, then ends its context.
func supervise(t *testing.T, cfg Config, done func(*sup) bool) *sup {
	t.Helper()
	s := &sup{}
	cfg.Down = func(d Down) { s.mu.Lock(); defer s.mu.Unlock(); s.down = append(s.down, d) }
	cx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		Supervise(cx, cfg, func(m string) { s.mu.Lock(); defer s.mu.Unlock(); s.said = append(s.said, m) })
	}()
	for deadline := time.Now().Add(5 * time.Second); !done(s); time.Sleep(5 * time.Millisecond) {
		select {
		case <-ended:
			t.Fatalf("Supervise gave up: %q", s.notes())
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("still waiting: said %q", s.notes())
		}
	}
	cancel()
	<-ended
	return s
}

// ran is true once the fake has run n times.
func ran(runs string, n int) func(*sup) bool {
	return func(*sup) bool {
		b, _ := os.ReadFile(runs)
		return strings.Count(string(b), "\n") >= n
	}
}

func count(t *testing.T, runs string) int { return strings.Count(mustRead(t, runs), "\n") }

func TestRestartsAnEarlyExit(t *testing.T) {
	cfg, runs := fake(t, `[ "$n" -lt 3 ] && exit 1; exec sleep 30`)
	s := supervise(t, cfg, ran(runs, 3))
	if said := s.notes(); len(said) != 2 || said[0] != "merge train exited (1); restarting" {
		t.Errorf("reports = %q", said)
	}
	if d := s.downs(); len(d) != 2 || d[0].Why != "it died (exit 1)" || d[0].Since.IsZero() || d[0].Next.Before(d[0].Since) {
		t.Errorf("down = %+v", d)
	}
}

func TestStartsANewRunAtOnceAfterItsHours(t *testing.T) {
	cfg, runs := fake(t, `[ "$n" -lt 3 ] && exit 0; exec sleep 30`)
	cfg.Retry, cfg.Slow = time.Hour, time.Hour
	s := supervise(t, cfg, ran(runs, 3))
	if said := s.notes(); len(said) != 2 || said[0] != "merge train stopped after its hours; starting a new one" {
		t.Errorf("reports = %q", said)
	}
	for _, d := range s.downs() {
		if d != (Down{}) {
			t.Errorf("down = %+v, want none", d)
		}
	}
}

func TestWaitsWhileAnotherTrainHoldsTheLock(t *testing.T) {
	cfg, runs := fake(t, `[ "$n" -lt 3 ] && exit 3; exec sleep 30`)
	s := supervise(t, cfg, ran(runs, 3))
	if said := s.notes(); len(said) != 1 || !strings.Contains(said[0], "another") {
		t.Errorf("reports = %q, want one 'another train' note", said)
	}
	for _, d := range s.downs() {
		if d != (Down{}) {
			t.Errorf("down = %+v, want none while another train runs", d)
		}
	}
}

func TestSlowsDownAfterRepeatedRefusals(t *testing.T) {
	cfg, runs := fake(t, `exit 2`)
	cfg.Slow = time.Hour
	s := supervise(t, cfg, func(s *sup) bool { return len(s.downs()) >= refusals })
	time.Sleep(10 * cfg.Retry)
	if got := count(t, runs); got != refusals {
		t.Errorf("runs = %d, want %d and then the slow pace", got, refusals)
	}
	if said := s.notes(); len(said) != 1 || !strings.Contains(said[0], "refused to start") || !strings.Contains(said[0], "train.log") {
		t.Errorf("reports = %q, want one pointing at the log", said)
	}
	d := s.downs()
	if first, last := d[0], d[len(d)-1]; last.Why != "it refused to start" || !last.NoRun || last.Since != first.Since || time.Until(last.Next) < 50*time.Minute {
		t.Errorf("down = %+v", d)
	}
}

func TestKeepsTryingARefusedTrainSayingSoOnce(t *testing.T) {
	cfg, runs := fake(t, `exit 2`)
	cfg.Slow = 10 * time.Millisecond
	s := supervise(t, cfg, ran(runs, refusals+3))
	if said := s.notes(); len(said) != 1 {
		t.Errorf("reports = %q, want one", said)
	}
}

func TestKeepsTryingAScriptThatCannotStart(t *testing.T) {
	cfg, runs := fake(t, "exec sleep 30")
	script := cfg.Script
	cfg.Script = script + ".later"
	cfg.Name, cfg.Retry, cfg.Slow = "dispatcher", time.Hour, 10*time.Millisecond
	s := supervise(t, cfg, func(s *sup) bool {
		if len(s.downs()) == 3 {
			_ = os.Link(script, script+".later")
		}
		return ran(runs, 1)(s)
	})
	if said := s.notes(); len(said) != 1 || !strings.HasPrefix(said[0], "dispatcher cannot start: ") {
		t.Errorf("reports = %q", said)
	}
	if d := s.downs(); !strings.HasPrefix(d[0].Why, "it cannot start: ") || d[len(d)-1].Since != d[0].Since {
		t.Errorf("down = %+v", d)
	}
}

func TestCancelStopsTheTrainAndItsChildren(t *testing.T) {
	// The child holds the FIFO alive open and reports in only once exec'd: a
	// bash child signalled between fork and exec still has bash's handlers, so
	// it ran the EXIT trap too or lost the signal.
	cfg, _ := fake(t, `trap 'echo exited >>"$0.trap"' EXIT; sh -c 'exec 3>"$0"; echo up >&3; exec sleep 30' "$0.alive" & wait`)
	if err := syscall.Mkfifo(cfg.Script+".alive", 0o600); err != nil {
		t.Fatal(err)
	}
	cx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { Supervise(cx, cfg, func(string) {}); close(done) }()
	alive, err := os.Open(cfg.Script + ".alive") // blocks until the child opens it
	if err != nil {
		t.Fatal(err)
	}
	defer alive.Close()
	if _, err := io.ReadFull(alive, make([]byte, len("up\n"))); err != nil {
		t.Fatal(err)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Supervise did not return after cancel")
	}
	if got := mustRead(t, cfg.Script+".trap"); got != "exited\n" {
		t.Errorf("the train's EXIT trap wrote %q, want one exited", got)
	}
	// end of file comes when the child, the only writer, is gone
	gone := make(chan error, 1)
	go func() { _, err := io.ReadAll(alive); gone <- err }()
	select {
	case err := <-gone:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(5 * time.Second):
		t.Error("the train's child still runs")
	}
}

func TestLogsToTheLogFile(t *testing.T) {
	cfg, runs := fake(t, `echo round one; exec sleep 30`)
	supervise(t, cfg, func(s *sup) bool {
		b, _ := os.ReadFile(cfg.Log)
		return ran(runs, 1)(s) && len(b) > 0
	})
	if !strings.Contains(mustRead(t, cfg.Log), "round one") {
		t.Errorf("log = %q", mustRead(t, cfg.Log))
	}
}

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
	cfg, runs := fake(t, `[ "$n" -lt 2 ] && exit 1; exec sleep 30`)
	cfg.Name, cfg.Args = "dispatcher", []string{"--decisions", "d.json"}
	cfg.Notify = "herr-nilsson-r"
	s := supervise(t, cfg, ran(runs, 2))
	if got := mustRead(t, runs); !strings.HasPrefix(got, "--notify herr-nilsson-r --decisions d.json\n") {
		t.Errorf("runs = %q", got)
	}
	if said := s.notes(); len(said) != 1 || said[0] != "dispatcher exited (1); restarting" {
		t.Errorf("reports = %q", said)
	}
}
