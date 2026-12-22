package train

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// roundScript is a script in rounds: a round's work runs in its own process
// (which the stop must not reach), and it ends after the round it is asked in.
const roundScript = `stop=0; trap 'stop=1' USR1
while :; do
  bash -c 'sleep 0.3; echo merged' >>"$0.rounds"
  [ "$stop" = 1 ] && exit 0
done`

func lines(path string) int {
	b, _ := os.ReadFile(path)
	return strings.Count(string(b), "\n")
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("timed out waiting for " + what)
		}
	}
}

func supervised(t *testing.T, cfg Config) (notes func() []string) {
	t.Helper()
	cx, cancel := context.WithCancel(context.Background())
	done, said := make(chan struct{}), make(chan string, 100)
	go func() { Supervise(cx, cfg, func(s string) { said <- s }); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return func() (out []string) {
		for len(said) > 0 {
			out = append(out, <-said)
		}
		return out
	}
}

func TestRoundsEndAfterTheRoundAndStartAgainOnCancel(t *testing.T) {
	cfg, runs := fake(t, roundScript)
	cfg.Stop = NewStop("merge train")
	notes := supervised(t, cfg)
	waitFor(t, "the run", func() bool { return lines(runs) == 1 })
	time.Sleep(100 * time.Millisecond) // in the first round, its trap set
	cx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := Rounds(cx, cfg.Stop); err != nil {
		t.Fatal(err)
	}
	if got := lines(cfg.Script + ".rounds"); got != 1 {
		t.Fatalf("rounds finished = %d, want the one in progress", got)
	}
	time.Sleep(200 * time.Millisecond)
	if got := lines(runs); got != 1 {
		t.Fatalf("started %d times while stopped", got)
	}
	cfg.Stop.Cancel()
	waitFor(t, "the restart", func() bool { return lines(runs) == 2 })
	if n := notes(); len(n) != 0 {
		t.Fatalf("notes = %q, want none", n)
	}
}

func TestRoundsGiveUpInTime(t *testing.T) {
	cfg, runs := fake(t, "trap '' USR1; sleep 10")
	cfg.Stop = NewStop("dispatcher")
	supervised(t, cfg)
	waitFor(t, "the run", func() bool { return lines(runs) == 1 })
	time.Sleep(100 * time.Millisecond)
	cx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if err := Rounds(cx, cfg.Stop); err == nil || err.Error() != "the dispatcher did not end its round in time" {
		t.Fatalf("err = %v", err)
	}
}

func TestRoundsAScriptThatEndedIsStopped(t *testing.T) {
	cfg, _ := fake(t, "exit 0")
	cfg.Stop = NewStop("merge train")
	notes := supervised(t, cfg)
	waitFor(t, "its end", func() bool { return len(notes()) > 0 })
	cx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := Rounds(cx, cfg.Stop); err != nil {
		t.Fatal(err)
	}
}

func TestRoundsAgainAfterACancelWithNoRun(t *testing.T) {
	cfg, runs := fake(t, "exit 3")
	cfg.Stop, cfg.Retry = NewStop("merge train"), time.Hour
	supervised(t, cfg)
	waitFor(t, "the run", func() bool { return lines(runs) == 1 })
	for range 2 {
		cx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		if err := Rounds(cx, cfg.Stop); err != nil {
			t.Fatal(err)
		}
		cancel()
		cfg.Stop.Cancel()
	}
}

func TestAnAskAfterACancelIsNotMetByTheOneBefore(t *testing.T) {
	s := NewStop("merge train")
	s.Ask()
	before, _ := s.state()
	s.Cancel()
	idle := s.Ask()
	if s.rest(before); closed(s.idle) {
		t.Fatal("met by the end of the round before the cancel")
	}
	now, _ := s.state()
	s.rest(now)
	<-idle
}

func TestRoundsDuringTheRetryWait(t *testing.T) {
	cfg, runs := fake(t, "exit 3")
	cfg.Stop, cfg.Retry = NewStop("merge train"), time.Hour
	ended := make(chan struct{}, 1)
	cfg.Down = func(Down) { ended <- struct{}{} }
	supervised(t, cfg)
	<-ended
	time.Sleep(100 * time.Millisecond) // in the wait
	if got := lines(runs); got != 1 {
		t.Fatalf("started %d times", got)
	}
	cx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := Rounds(cx, cfg.Stop); err != nil {
		t.Fatal(err)
	}
}

func TestCancelWithoutAskAndAnUnwritableLog(t *testing.T) {
	NewStop("merge train").Cancel()
	cfg, _ := fake(t, "exit 0")
	cfg.Log = t.TempDir() // a directory: not writable as a file
	notes := supervised(t, cfg)
	waitFor(t, "the note", func() bool { return len(notes()) > 0 })
}
