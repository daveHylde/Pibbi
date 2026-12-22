// Package train runs the repo's merge train (merge-train.sh), and the same way
// the dispatcher (dispatch.sh), as tingfinn's child: started with the
// dashboard, started again whenever it ends, stopped when the dashboard quits,
// or after its round when a restart of the board asks for it (Stop).
// The script keeps all the logic.
package train

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// Config says how to run the train.
type Config struct {
	Name   string        // what the notes call it; "" = "merge train"
	Script string        // merge-train.sh, or a script with its exit codes
	Notify string        // herdr agent the train reports to
	Args   []string      // more arguments, after --notify <Notify>
	Dir    string        // the repo's checkout
	Log    string        // file the train's output is appended to
	Retry  time.Duration // wait before a restart, or before trying again while another train holds the lock
	Stop   *Stop         // asks the script to end after its round; nil = never asked
	Slow   time.Duration // wait after repeated refusals or a failed start; 0 = 5 minutes
	Down   func(Down)    // told after each run why it is down; nil = nobody asks
}

// Down is why the supervised script does not run; the zero Down says nothing:
// it ran its hours (its status.json says so) or another one runs.
type Down struct {
	Why         string    // "it refused to start", "it cannot start: …", "it died (exit 1)"
	NoRun       bool      // the latest try ran no train (refused, cannot start): status.json still says why the last one ended
	Since, Next time.Time // since when, and when it is started again
}

// merge-train.sh's exit codes.
const (
	exitStopped = 0 // ran its hours (or --once)
	exitUsage   = 2 // bad arguments, not a GitHub checkout, or gh failing
	exitLocked  = 3 // another train holds the repo's lock
)

// refusals is how many exit-2 runs in a row Supervise retries at Retry before
// it slows down: a gh call can fail for a moment (network, token refresh).
const refusals = 3

// Stop asks a supervised script to end after its round (SIGUSR1 to the script
// alone, so what it runs finishes): between Ask and Cancel it is not started again.
type Stop struct {
	name             string
	mu               sync.Mutex
	asked, off, idle chan struct{} // closed: by Ask; by Cancel; once no run is left
}

// NewStop is the Stop of the script the notes call name.
func NewStop(name string) *Stop {
	return &Stop{name: name, asked: make(chan struct{}), off: make(chan struct{}), idle: make(chan struct{})}
}

// Ask asks for the stop; the channel closes once the script has ended.
func (s *Stop) Ask() <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !closed(s.asked) {
		close(s.asked)
	}
	return s.idle
}

// Cancel takes the ask back: a script that has ended, or ends for it, is started again.
func (s *Stop) Cancel() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !closed(s.asked) {
		return
	}
	close(s.off)
	s.asked, s.off = make(chan struct{}), make(chan struct{})
	if closed(s.idle) {
		s.idle = make(chan struct{})
	}
}

func (s *Stop) state() (asked, off chan struct{}) {
	if s == nil {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.asked, s.off
}

// rest marks that no run is left for asked; an ask taken back meanwhile is not met.
func (s *Stop) rest(asked chan struct{}) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.asked == asked && !closed(s.idle) {
		close(s.idle)
	}
}

func closed(c chan struct{}) bool {
	select {
	case <-c:
		return true
	default:
		return false
	}
}

// Rounds asks each of stops to end after its round and returns once all have.
// When ctx ends first it takes every ask back and says which script runs on.
func Rounds(ctx context.Context, stops ...*Stop) error {
	idle := make([]<-chan struct{}, len(stops))
	for i, s := range stops {
		idle[i] = s.Ask()
	}
	for i, c := range idle {
		select {
		case <-c:
		case <-ctx.Done():
			for _, s := range stops {
				s.Cancel()
			}
			return fmt.Errorf("the %s did not end its round in time", stops[i].name)
		}
	}
	return nil
}

// Supervise keeps the train running until ctx ends: after its hours it starts a
// new one at once, and one that refuses to start or cannot start is tried again
// at the slow pace. It reports in one line through say, and each run's end
// through cfg.Down. When ctx ends it stops the train and its children and
// returns once they are gone.
func Supervise(ctx context.Context, cfg Config, say func(string)) {
	name := cfg.Name
	if name == "" {
		name = "merge train"
	}
	// Nothing of it runs any more, so a Stop is met.
	defer func() {
		asked, _ := cfg.Stop.state()
		cfg.Stop.rest(asked)
	}()
	slow := cfg.Slow
	if slow == 0 {
		slow = 5 * time.Minute
	}
	waiting, refused, failed := false, 0, false
	var down Down
	for {
		asked, off := cfg.Stop.state()
		if asked != nil && closed(asked) {
			cfg.Stop.rest(asked)
			select {
			case <-ctx.Done():
				return
			case <-off:
				continue
			}
		}
		code, signalled, err := run(ctx, cfg, asked)
		if ctx.Err() != nil {
			return
		}
		if signalled {
			continue
		}
		wait, why := cfg.Retry, ""
		switch {
		case err != nil:
			why = fmt.Sprintf("it cannot start: %v", err)
			if !failed {
				say(fmt.Sprintf("%s cannot start: %v; trying again every 5 minutes", name, err))
			}
			waiting, refused, failed, wait = false, 0, true, slow
		case code == exitStopped:
			say(name + " stopped after its hours; starting a new one")
			waiting, refused, failed, wait = false, 0, false, 0
		case code == exitUsage:
			why = "it refused to start"
			if refused++; refused >= refusals {
				wait = slow
			}
			if refused == refusals {
				say(name + " refused to start, trying again every 5 minutes; see " + cfg.Log)
			}
			waiting, failed = false, false
		case code == exitLocked:
			if !waiting {
				say("another " + name + " runs for this repo; taking over when it stops")
			}
			waiting, refused, failed = true, 0, false
		default:
			why = fmt.Sprintf("it died (exit %d)", code)
			say(fmt.Sprintf("%s exited (%d); restarting", name, code))
			waiting, refused, failed = false, 0, false
		}
		if cfg.Down != nil {
			now := time.Now()
			// A refusal or failed start ran nothing: the outage is the one before it.
			since := now
			if (refused > 0 || failed) && !down.Since.IsZero() {
				since = down.Since
			}
			down = Down{}
			if why != "" {
				down = Down{Why: why, NoRun: refused > 0 || failed, Since: since, Next: now.Add(wait)}
			}
			cfg.Down(down)
		}
		select {
		case <-ctx.Done():
			return
		case <-asked:
		case <-time.After(wait):
		}
	}
}

// run starts the train in its own process group and waits for it; when ctx
// ends first it sends the group SIGTERM (SIGKILL after 10 s) and waits. When
// asked closes, the script alone is sent SIGUSR1 (signalled).
func run(ctx context.Context, cfg Config, asked <-chan struct{}) (code int, signalled bool, err error) {
	_ = os.MkdirAll(filepath.Dir(cfg.Log), 0o755) // the open says what is wrong
	log, err := os.OpenFile(cfg.Log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return 0, false, err
	}
	defer log.Close()
	cmd := exec.Command(cfg.Script, append([]string{"--notify", cfg.Notify}, cfg.Args...)...)
	cmd.Dir, cmd.Stdout, cmd.Stderr = cfg.Dir, log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	dieWithParent(cmd.SysProcAttr)
	if err := cmd.Start(); err != nil {
		return 0, false, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	for running := true; running; {
		select {
		case err = <-done:
			running = false
		case <-asked:
			_ = syscall.Kill(cmd.Process.Pid, syscall.SIGUSR1)
			asked, signalled = nil, true
		case <-ctx.Done():
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
			select {
			case err = <-done:
			case <-time.After(10 * time.Second): // coverage-ignore: only a script that ignores SIGTERM for 10 s
				_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) // coverage-ignore: only after 10 s
				err = <-done                                        // coverage-ignore: only after 10 s
			}
			running = false
		}
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode(), signalled, nil
	}
	return 0, signalled, err
}
