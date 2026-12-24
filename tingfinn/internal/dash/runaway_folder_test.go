package dash

// A session folder at folderLimit is told of whether or not it grows; only a
// growing one has a command stopped. The boards see made-up processes; the
// signals are recorded, none is sent.

import (
	"strings"
	"testing"
	"time"
)

// fullFolderOrg is a folderOrg whose folder is over the limit: `make leak` holds
// a file in it and writes nothing.
func fullFolderOrg(t *testing.T) *runOrg {
	o := folderOrg(t)
	o.folders["aaaaaa"] = 60 << 30
	return o
}

func TestAFullSessionFolderThatDoesNotGrowIsToldOfOnce(t *testing.T) {
	o := fullFolderOrg(t)
	mails := o.quietly(30*time.Second, 5*time.Second)
	msgs := mailbox(t, "spec7-owner")
	if len(mails) != 1 || len(msgs) != 1 {
		t.Fatalf("mails %q, to the session %q", mails, msgs)
	}
	has(t, mails, "from tingfinn: warned: ", "spec7-owner", o.root+"/aaaaaa", "60.0 GB", "nothing is being stopped")
	has(t, msgs, "from tingfinn: urgent: ", o.root+"/aaaaaa", "60.0 GB", "Nothing is being stopped")
	for _, s := range append(mails, msgs...) {
		if strings.Contains(s, "make leak") || strings.Contains(s, "stopped at") {
			t.Errorf("names a command or promises a stop: %q", s)
		}
	}
	if got := o.quietly(20*time.Minute, 5*time.Second); len(got) != 0 {
		t.Errorf("again: %q", got)
	}
	o.restart()
	claimSessionBox(t, "spec7-owner", "w:p1") // the new board has new mailboxes
	if got := o.quietly(10*time.Minute, 5*time.Second); len(got) != 0 || len(mailbox(t, "spec7-owner")) != 0 {
		t.Errorf("after the restart: %q", got)
	}
	// under the limit and over it again is news
	o.folders["aaaaaa"] = 1 << 30
	o.quietly(6*time.Minute, 5*time.Second)
	o.folders["aaaaaa"] = 60 << 30
	if got := o.quietly(6*time.Minute, 5*time.Second); len(got) != 1 || len(mailbox(t, "spec7-owner")) != 1 {
		t.Errorf("over it again: %q", got)
	}
	o.stopped()
}

func TestAFullFolderThatGrowsLaterGetsTheCommandItsWarningAndTwoMinutes(t *testing.T) {
	o := fullFolderOrg(t)
	o.quietly(time.Minute, 5*time.Second)
	mails := o.write(15*time.Second, 5*time.Second)
	if len(mails) != 1 {
		t.Fatalf("mails %q", mails)
	}
	has(t, mails, "warned: `bash -c make leak`", "stopped at")
	o.write(105*time.Second, 5*time.Second)
	o.stopped()
	o.write(30*time.Second, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")
}

func TestTheFullFolderOfAnEndedSessionIsToldToHerrNilssonAlone(t *testing.T) {
	o := fullFolderOrg(t)
	o.sessionFolder("aaaaaa", "s-gone", 999, "s999")
	o.table = []proc{piProc, helper(110)}
	o.h.fail = "agent prompt"
	o.quietly(30*time.Second, 5*time.Second)
	if !strings.Contains(o.m.status, "herdr failed") {
		t.Errorf("status %q", o.m.status)
	}
	o.h.fail = ""
	mails := o.quietly(10*time.Minute, 5*time.Second)
	if len(mails) != 1 {
		t.Fatalf("mails %q", mails)
	}
	has(t, mails, o.root+"/aaaaaa", "60.0 GB", "no running session", "nothing is being stopped")
	if msgs := mailbox(t, "spec7-owner"); len(msgs) != 0 {
		t.Errorf("to the session %q", msgs)
	}
	o.stopped()
}

func TestAnotherPlaceIsJudgedWhileACommandIsStopped(t *testing.T) {
	o := newRunOrg(t)
	o.pct = 96
	o.level()
	o.sessionFolder("bbbbbb", "s-two", 999, "s999")
	var during []string
	o.inGrace(func() {
		o.folders = map[string]uint64{"bbbbbb": 60 << 30}
		o.m.folders.at = time.Time{}
		during = o.quietly(15*time.Second, 5*time.Second)
	})
	o.write(15*time.Second, 5*time.Second)
	has(t, during, o.root+"/bbbbbb", "60.0 GB")
}
