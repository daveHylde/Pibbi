package dash

// A stop that leaves a process running is never said to have stopped it. The
// boards see made-up processes; the signals are recorded, none is sent.

import (
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// refuse has o's kill answer err for the given pids, leaving them running.
func (o *runOrg) refuse(err error, pids ...int) {
	kill := o.m.kill
	o.m.kill = func(pid int, sig syscall.Signal) error {
		if slices.Contains(pids, pid) {
			return err
		}
		return kill(pid, sig)
	}
}

// claimsNoStop expects neither herr-nilsson nor the session to hear of a stop.
func (o *runOrg) claimsNoStop(mails []string) {
	o.t.Helper()
	for _, s := range append(slices.Clone(mails), mailbox(o.t, "spec7-owner")...) {
		if strings.Contains(s, "stopped `") {
			o.t.Errorf("says it was stopped: %q", s)
		}
	}
}

func TestARefusedSignalIsNotReportedAsAStop(t *testing.T) {
	for name, c := range map[string]struct {
		pct    uint64
		refuse []int
	}{
		"at once at 96%":        {96, []int{200, 201}},
		"one of the two":        {96, []int{201}},
		"two minutes after 81%": {81, []int{200, 201}},
	} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			o.pct = c.pct
			o.level()
			o.refuse(syscall.EPERM, c.refuse...)
			mails := o.write(5*time.Minute, 5*time.Second)
			o.claimsNoStop(mails)
			var refused []string
			for _, s := range mails {
				if strings.Contains(s, "could not be stopped") {
					refused = append(refused, s)
				}
			}
			if len(refused) != 1 {
				t.Fatalf("mails %q", mails)
			}
			has(t, refused, "`bash -c make leak`", "spec7-owner", "operation not permitted")
			// it may be signalled after all: then it is stopped, and said to be
			o.wire()
			mails = o.write(10*time.Second, 5*time.Second)
			has(t, mails, "stopped `bash -c make leak`")
			if slices.ContainsFunc(o.table, func(p proc) bool { return p.PID == 200 || p.PID == 201 }) {
				t.Errorf("still running: %+v", o.table)
			}
		})
	}
}

// The process was gone when the signal came: that is stopped, not refused.
func TestAProcessGoneAtTheSignalIsNotARefusal(t *testing.T) {
	o := newRunOrg(t)
	o.pct = 96
	o.level()
	kill := o.m.kill
	o.m.kill = func(pid int, sig syscall.Signal) error {
		kill(pid, sig)
		return syscall.ESRCH
	}
	mails := o.write(15*time.Second, 5*time.Second)
	has(t, mails, "stopped `bash -c make leak`")
}

// The session ends between SIGTERM and SIGKILL: what ignored the first is not
// killed, so it was not stopped.
func TestWhatOutlivesTheGraceIsNotReportedAsStopped(t *testing.T) {
	o := newRunOrg(t)
	o.pct = 96
	o.level()
	o.ignores[201] = true
	o.m.sleep = func(time.Duration) { o.reused[100] = "another process" }
	mails := o.write(time.Minute, 5*time.Second)
	o.claimsNoStop(mails)
	has(t, mails, "could not be stopped", "session that has ended")
	o.stopped("TERM 200", "TERM 201")
}

// A process that ended and was not reaped is in no process table, though its
// start time can still be read: it is stopped.
func TestAnUnreapedProcessIsStopped(t *testing.T) {
	o := newRunOrg(t)
	o.pct = 96
	o.level()
	o.reused[201] = "s201" // read by pid even once it is gone from the table
	mails := o.write(15*time.Second, 5*time.Second)
	has(t, mails, "stopped `bash -c make leak`")
}
