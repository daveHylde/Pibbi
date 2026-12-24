package dash

// The five seconds between SIGTERM and SIGKILL: the board still looks, and does
// not take the command it is stopping for a new one. The boards see made-up
// processes and record their signals; none is sent.

import (
	"slices"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// inGrace runs f once, in the first grace sleep of o's board.
func (o *runOrg) inGrace(f func()) {
	done := false
	o.m.sleep = func(time.Duration) {
		if !done {
			done = true
			f()
		}
	}
}

func naming(texts []string, part string) []string {
	return slices.DeleteFunc(slices.Clone(texts), func(s string) bool { return !strings.Contains(s, part) })
}

func TestALookDuringTheGraceDoesNotTakeTheCommandForANewOne(t *testing.T) {
	for name, c := range map[string]struct {
		pct uint64
		box int // mails to the session
	}{"at 95% and more": {96, 1}, "below 95%": {81, 2}} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			o.pct = c.pct
			o.level()
			// it ignores SIGTERM and keeps writing
			o.ignores[200], o.ignores[201] = true, true
			looked := false
			o.inGrace(func() {
				looked = true
				o.write(10*time.Second, 5*time.Second)
			})
			var mails []string
			for i := 0; i < 60 && !looked; i++ {
				mails = append(mails, o.write(5*time.Second, 5*time.Second)...)
			}
			// killed: nothing writes any more
			mails = append(mails, o.quietly(3*time.Minute, 5*time.Second)...)
			if !looked {
				t.Fatal("never stopped")
			}
			if got := naming(mails, "stopped `"); len(got) != 1 {
				t.Errorf("stopped mails %q", got)
			}
			if len(mails) != c.box {
				t.Errorf("mails %q", mails)
			}
			if msgs := mailbox(t, "spec7-owner"); len(msgs) != c.box {
				t.Errorf("to the session %q", msgs)
			}
			o.stopped("TERM 200", "TERM 201", "KILL 200", "KILL 201")
		})
	}
}

// A look read during the grace and judged only after the stop's result saw the
// command still running.
func TestALookBegunDuringAStopIsNotJudgedAfterIt(t *testing.T) {
	o := newRunOrg(t)
	o.pct = 96
	o.level()
	o.ignores[200], o.ignores[201] = true, true
	var late tea.Msg
	o.inGrace(func() {
		// more was written since the look that stopped it
		o.now = o.now.Add(5 * time.Second)
		o.grown += 100 << 20
		o.sizes[leak] = [2]uint64{o.sizes[leak][0] + 100<<20, o.sizes[leak][1]}
		o.level()
		late = o.m.tmpLookCmd()()
		// the look keeps its table: the signals change a copy
		o.table = slices.Clone(o.table)
	})
	for range 3 {
		if o.signals == nil {
			o.write(5*time.Second, 5*time.Second)
		}
	}
	if late == nil {
		t.Fatal("never stopped")
	}
	n, box := len(sent(o.h)), len(mailbox(t, "spec7-owner"))
	drive(t, o.m, func() tea.Msg { return late })
	if got := sent(o.h)[n:]; len(got) != 0 || len(mailbox(t, "spec7-owner")) != box {
		t.Errorf("mails %q, box %q", got, mailbox(t, "spec7-owner"))
	}
	o.stopped("TERM 200", "TERM 201", "KILL 200", "KILL 201")
}
