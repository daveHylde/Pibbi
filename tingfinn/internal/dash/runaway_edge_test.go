package dash

// What the runaway watch does when things go wrong: a command that ends or is
// overtaken, mail or a file that cannot be written. The boards see made-up
// processes and record their signals; none is sent.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// restart closes o's board and opens another on the same state.
func (o *runOrg) restart() {
	o.m.releaseTmp()
	table := o.table
	o.start()
	o.fake()
	o.wire()
	o.table = table
}

func TestAWarningForACommandThatEndedIsDropped(t *testing.T) {
	o := newRunOrg(t)
	o.write(15*time.Second, 5*time.Second)
	// the command ends; its session writes nothing more for a while
	o.table = []proc{piProc, helper(110)}
	o.quietly(3*time.Minute, 5*time.Second)
	o.stopped()
	// the next one gets its own warning and its own two minutes
	next := cmdProc(300, 100, "bash", "-c", "make again")
	o.table = append(o.table, next, child(301, next, "/faked/tmp/"+leak+"/f"))
	mails := o.write(45*time.Second, 5*time.Second)
	has(t, mails, "warned: `bash -c make again`")
	o.stopped()
	o.write(2*time.Minute, 5*time.Second)
	o.stopped("TERM 300", "TERM 301")
}

func TestAnotherCommandTakingOverIsWarnedOnItsOwn(t *testing.T) {
	o := newRunOrg(t)
	o.write(15*time.Second, 5*time.Second)
	// the warned one still runs but lets go; another writes what grows
	next := cmdProc(300, 100, "bash", "-c", "other")
	o.table = []proc{piProc, makeIt, child(201, makeIt), next, child(301, next, "/faked/tmp/"+leak+"/f")}
	mails := o.write(time.Minute, 5*time.Second)
	has(t, mails, "warned: `bash -c other`")
	o.stopped()
	o.write(2*time.Minute, 5*time.Second)
	o.stopped("TERM 300", "TERM 301")
}

// A session is one by its folder's owner record too, with no state file and
// another name than pi: its command is stopped, it is not.
func TestASessionKnownByItsFolderIsNeverStopped(t *testing.T) {
	file := "/faked/tmp/" + leak + "/f"
	owner := piProc
	owner.Comm = "node"
	t.Run("its command", func(t *testing.T) {
		o := newRunOrg(t)
		if err := os.Remove(filepath.Join(o.states, "100.json")); err != nil {
			t.Fatal(err)
		}
		o.sessionFolder("aaaaaa", "s-one", 100, "s100")
		o.table = []proc{owner, makeIt, child(201, makeIt, file)}
		o.pct = 96
		mails := o.write(15*time.Second, 5*time.Second)
		has(t, mails, "stopped `bash -c make leak`", "s-one")
		o.stopped("TERM 200", "TERM 201")
	})
	t.Run("itself holding what grows", func(t *testing.T) {
		o := newRunOrg(t)
		holding := piProc
		holding.Files = []string{file}
		o.table = []proc{holding, makeIt, child(201, makeIt, file)}
		o.pct = 96
		mails := o.write(time.Minute, 5*time.Second)
		has(t, mails, "not clear which command", "nothing is stopped")
		o.stopped()
	})
}

func TestACommandWithoutArgumentsIsNamedByItsName(t *testing.T) {
	o := newRunOrg(t)
	bare := cmdProc(200, 100, "writer")
	bare.Argv = nil
	o.table = []proc{piProc, bare, child(201, bare, "/faked/tmp/"+leak+"/f")}
	has(t, o.write(15*time.Second, 5*time.Second), "warned: `writer`")
}

// The warning is kept in memory when it cannot be kept on disk: sent once, and
// the stop comes.
func TestAWarningThatCannotBeSavedStillHolds(t *testing.T) {
	for name, breaks := range map[string]func(*runOrg){
		"the file cannot be written": func(o *runOrg) {
			if err := os.MkdirAll(filepath.Join(o.state, "runaway.json.tmp"), 0o700); err != nil {
				o.t.Fatal(err)
			}
		},
		"no state folder": func(o *runOrg) { o.state, o.m.tmpState = "", "" },
	} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			breaks(o)
			mails := o.write(time.Minute, 5*time.Second)
			if len(mails) != 1 {
				t.Fatalf("mails %q", mails)
			}
			if o.state != "" && !strings.Contains(o.m.status, "runaway file: ") {
				t.Errorf("status %q", o.m.status)
			}
			o.write(2*time.Minute, 5*time.Second)
			o.stopped("TERM 200", "TERM 201")
		})
	}
}

func TestOneLookAtTheTempDirectoryRunsAtATime(t *testing.T) {
	o := newRunOrg(t)
	o.run(5 * time.Second)
	first := o.m.tmpLookCmd()
	if first == nil || o.m.tmpLookCmd() != nil {
		t.Fatal("a second look started beside the first")
	}
	drive(t, o.m, first)
	if o.m.tmpLookCmd() == nil {
		t.Error("no look after the first ended")
	}
}

// A warned folder is looked at though the last walk of all folders did not name
// it: its stop still comes.
func TestAWarnedFolderIsFollowedWhenTheWalkMissesIt(t *testing.T) {
	o := folderOrg(t)
	o.folders["aaaaaa"] = 60 << 30
	o.write(45*time.Second, 5*time.Second)
	o.stopped()
	o.m.folders.entries = nil
	o.write(150*time.Second, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")
}

// A warning is gone, on disk too, once its place is under its limit: what grows
// there later, after a restart, is warned anew and not stopped on the old one.
func TestAWarningIsForgottenWhenItsPlaceIsUnderTheLimit(t *testing.T) {
	for name, c := range map[string]struct {
		org         func(*testing.T) *runOrg
		under, over func(*runOrg)
	}{
		"the temp directory": {newRunOrg,
			func(o *runOrg) { o.pct, o.grown = 10, 0; o.level() },
			func(o *runOrg) { o.pct = 81; o.level() }},
		"a session folder": {func(t *testing.T) *runOrg {
			o := folderOrg(t)
			o.folders["aaaaaa"] = 60 << 30
			return o
		},
			func(o *runOrg) { o.folders["aaaaaa"] = 1 << 30 },
			func(o *runOrg) { o.folders["aaaaaa"] = 60 << 30 }},
	} {
		t.Run(name, func(t *testing.T) {
			o := c.org(t)
			if got := o.write(45*time.Second, 5*time.Second); len(got) != 1 {
				t.Fatalf("mails %q", got)
			}
			c.under(o)
			o.quietly(6*time.Minute, 5*time.Second)
			o.restart()
			c.over(o)
			mails := o.write(45*time.Second, 5*time.Second)
			has(t, mails, "warned: `bash -c make leak`")
			o.stopped()
		})
	}
}

func TestANotClearMailThatFailsIsSentAgain(t *testing.T) {
	o := newRunOrg(t)
	o.table = []proc{piProc, helper(110), makeIt, child(201, makeIt)}
	o.h.fail = "agent prompt"
	o.write(time.Minute, 5*time.Second)
	if !strings.Contains(o.m.status, "herdr failed") {
		t.Errorf("status %q", o.m.status)
	}
	o.h.fail = ""
	mails := o.write(time.Minute, 5*time.Second)
	if len(mails) != 1 {
		t.Fatalf("mails %q", mails)
	}
	has(t, mails, "not clear which command", "nothing is stopped")
}

// herr-nilsson's mail failing keeps neither the session from hearing nor the
// command from being stopped.
func TestAWarningWhoseMailToHerrNilssonFailsStillHolds(t *testing.T) {
	o := newRunOrg(t)
	o.h.fail = "agent prompt"
	o.write(15*time.Second, 5*time.Second)
	if !strings.Contains(o.m.status, "herdr failed") {
		t.Errorf("status %q", o.m.status)
	}
	has(t, mailbox(t, "spec7-owner"), "your command `bash -c make leak`")
	o.write(3*time.Minute, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")
}

// A session that cannot be told is named in herr-nilsson's mail, with why.
func TestASessionThatCannotBeToldIsSaidToHerrNilsson(t *testing.T) {
	mailDir := func(parts ...string) string {
		return filepath.Join(append([]string{os.Getenv("XDG_STATE_HOME"), "herr-nilsson", "mail"}, parts...)...)
	}
	must := func(t *testing.T, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for name, c := range map[string]struct {
		session string
		block   func(t *testing.T)
		why     string
	}{
		"its mailbox was never claimed": {"unclaimed", func(*testing.T) {}, "unclaimed has no mailbox"},
		"its pane's box cannot be made": {"", func(t *testing.T) {
			must(t, os.MkdirAll(mailDir(), 0o700))
			must(t, os.WriteFile(mailDir("ci-w1_p1"), nil, 0o600))
		}, "not a directory"},
		"its pane's box cannot be claimed": {"", func(t *testing.T) {
			must(t, os.MkdirAll(mailDir("ci-w1_p1", "pane"), 0o700))
		}, "is a directory"},
	} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			writeSessionState(t, o.states, 100, "s100", c.session, "w1:p1")
			c.block(t)
			mails := o.write(15*time.Second, 5*time.Second)
			has(t, mails, "warned: `bash -c make leak`", "the session could not be told: ", c.why)
		})
	}
}
