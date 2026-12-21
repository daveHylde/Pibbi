// Package train runs the repo's merge train (merge-train.sh), and the same way
// the dispatcher (dispatch.sh), as tingfinn's child: started with the
// dashboard, restarted when it dies early, stopped when the dashboard quits.
// The script keeps all the logic.
package train

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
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
}

// merge-train.sh's exit codes.
const (
	exitStopped = 0 // ran its hours (or --once)
	exitUsage   = 2 // bad arguments, not a GitHub checkout, or gh failing
	exitLocked  = 3 // another train holds the repo's lock
)

// refusals is how many exit-2 runs in a row Supervise retries before giving
// up: a gh call can fail for a moment (network, token refresh).
const refusals = 3

// Supervise runs the train until ctx ends, its hours run out or it cannot
// start; it reports each exit in one line through say. When ctx ends it stops
// the train and its children and returns once they are gone.
func Supervise(ctx context.Context, cfg Config, say func(string)) {
	name := cfg.Name
	if name == "" {
		name = "merge train"
	}
	waiting, refused := false, 0
	for {
		code, err := run(ctx, cfg)
		if ctx.Err() != nil {
			return
		}
		switch {
		case err != nil:
			say(fmt.Sprintf("%s cannot start: %v", name, err))
			return
		case code == exitStopped:
			say(name + " stopped after its hours")
			return
		case code == exitUsage:
			if refused++; refused == refusals {
				say(name + " refused to start; see " + cfg.Log)
				return
			}
			waiting = false
		case code == exitLocked:
			if !waiting {
				say("another " + name + " runs for this repo; taking over when it stops")
			}
			waiting, refused = true, 0
		default:
			say(fmt.Sprintf("%s exited (%d); restarting", name, code))
			waiting, refused = false, 0
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(cfg.Retry):
		}
	}
}

// run starts the train in its own process group and waits for it; when ctx
// ends first it sends the group SIGTERM (SIGKILL after 10 s) and waits.
func run(ctx context.Context, cfg Config) (code int, err error) {
	log, err := os.OpenFile(cfg.Log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return 0, err
	}
	defer log.Close()
	cmd := exec.Command(cfg.Script, append([]string{"--notify", cfg.Notify}, cfg.Args...)...)
	cmd.Dir, cmd.Stdout, cmd.Stderr = cfg.Dir, log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	dieWithParent(cmd.SysProcAttr)
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err = <-done:
	case <-ctx.Done():
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		select {
		case err = <-done:
		case <-time.After(10 * time.Second):
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			err = <-done
		}
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode(), nil
	}
	return 0, err
}
