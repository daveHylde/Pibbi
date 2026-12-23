package dash

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

func TestParkedAddAndDrop(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.ok("parked", "add", "--name", "spec7-owner", "--reason", "fewer sessions; waits for Monday")
	b.ok("parked", "add", "--name", "spec7-owner", "--machine", "laptop", "--reason", "the other one")
	b.ok("parked", "add", "--name", "Spec7-Owner", "--reason", "waits for #12")
	got := b.doc().Parked
	if len(got) != 2 || got[1].Reason != "waits for #12" || got[1].Machine != "" || got[0].Machine != "laptop" || !got[1].Since.Equal(cmdNow) {
		t.Fatalf("parked = %+v", got)
	}
	b.refused("needs --name", "parked", "add", "--reason", "x")
	b.refused("needs --reason", "parked", "add", "--name", "grill-x", "--reason", " ")
	b.refused("needs --name", "parked", "drop")
	b.refused("no item on parked matches", "parked", "drop", "--name", "grill-x")
	// Another command keeps the field, as an older tingfinn does with any it does not know.
	b.ok("set", "--goal", "ship it")
	b.ok("parked", "drop", "--name", "spec7-owner")
	if got := b.doc().Parked; len(got) != 1 || got[0].Machine != "laptop" {
		t.Fatalf("after drop: %+v", got)
	}
	b.ok("parked", "drop", "--name", "spec7-owner", "--machine", "laptop")
	if raw, err := os.ReadFile(b.path); err != nil || !strings.Contains(string(raw), `"parked": []`) {
		t.Fatalf("file: %v %s", err, raw)
	}
	if err := os.WriteFile(b.path, []byte(`{"version":1,"parked":"spec7-owner"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	b.refused("parked", "parked", "add", "--name", "spec7-owner", "--reason", "x")
}

// park puts spec7-owner aside on o's board.
func park(o *org) {
	o.m.ov.doc.Parked = []nilsson.Parked{{Name: "spec7-owner", Reason: "waits for Monday"}}
}

// inTab gives spec7-owner a tab of the repo's workspace, its agent running or gone.
func inTab(o *org, status string, running bool) {
	t := nilsson.Tab{ID: "w:t7", Pos: 7, Label: "#7 thing", Status: status}
	if running {
		t.Agents = []string{"spec7-owner"}
	}
	o.m.ov.doc.Kids[0].Tab = t.Label
	o.m.ov.tabs[""] = []nilsson.Tab{t}
}

func TestAParkedSessionIsNotIdleAndIsSentNothing(t *testing.T) {
	for name, prs := range map[string][]gh.OpenPR{"with an open PR": {{Number: 42, HeadRefName: "feat/7-x"}}, "with no open PR": {}} {
		t.Run(name, func(t *testing.T) {
			o := newOrg(t)
			o.m.ov.prs = prs
			park(o)
			inTab(o, "idle", true)
			o.round.Sessions = []sessions.Session{owned("idle", o.now)}
			o.quiet(0, "just parked")
			o.quiet(time.Hour, "idle on purpose")
			o.quiet(time.Hour, "idle on purpose")
			if got := prompted(o, "spec7-owner"); len(got) != 0 {
				t.Fatalf("sent %q", got)
			}
			// Dropped, it is as before.
			o.m.ov.doc.Parked = nil
			o.after(0)
			o.after(11 * time.Minute)
			if len(prompted(o, "spec7-owner"))+len(sent(o.h)) == 0 {
				t.Fatal("nothing happens once dropped")
			}
		})
	}
}

func TestAParkedSessionIsNotWokenAfterAUsageLimitButItsStopIsMailed(t *testing.T) {
	o := newOrg(t)
	park(o)
	o.round.Sessions = []sessions.Session{limited(owned("idle", o.now), resetsAt(t, o.now.Add(time.Hour), false), o.now)}
	o.tells(0, "stopped spec7-owner", "on the error")
	o.after(2 * time.Hour)
	if got := prompted(o, "spec7-owner"); len(got) != 0 {
		t.Fatalf("sent %q", got)
	}
}

func TestAParkedSessionsQuestionUnreadMailAndStandstillAreReported(t *testing.T) {
	o := newOrg(t)
	park(o)
	s := owned("idle", o.now)
	s.Log.Decide, s.Log.DecideAt, s.Unread = "which one?", o.now, o.now
	o.round.Sessions = []sessions.Session{s}
	o.quiet(0, "just asked")
	o.tells(10*time.Minute, "undecided spec7-owner", "unread mail for spec7-owner")

	o = newOrg(t)
	park(o)
	o.round.Sessions = []sessions.Session{owned("working", o.now)}
	o.quiet(0, "just worked")
	o.tells(15*time.Minute, "stuck spec7-owner")
	if got := prompted(o, "spec7-owner"); len(got) != 0 {
		t.Fatalf("sent %q", got)
	}
}

func TestADeadParkedSessionIsMailedOnce(t *testing.T) {
	for name, tab := range map[string]bool{"its tab open": true, "no tab": false} {
		t.Run(name, func(t *testing.T) {
			o := newOrg(t)
			park(o)
			if tab {
				inTab(o, "", false)
			}
			o.quiet(0, "just gone")
			o.tells(10*time.Minute, "spec7-owner", "parked", "waits for Monday", "agent is gone")
			o.quiet(time.Hour, "told once")
			o.restart()
			park(o)
			if tab {
				inTab(o, "", false)
			}
			o.quiet(time.Hour, "told once, also after a restart")
		})
	}
}

func TestAParkedSessionsWorkHoldsOffNoStall(t *testing.T) {
	o := newOrg(t)
	readyWork(t, o.m)
	o.m.ov.tabs[""] = nil
	// The order's first ready item is the parked session's.
	o.m.ov.order = &workOrder{Order: []orderItem{{Number: 7, Title: "a", Approved: true}}}
	if n, _ := o.m.readyToStart(); n != 1 {
		t.Fatalf("ready = %d before it is parked", n)
	}
	o.m.ov.doc.Kids = nil
	park(o)
	if n, _ := o.m.readyToStart(); n != 0 {
		t.Fatalf("ready = %d: spec7-owner's issue is parked", n)
	}
	o.m.ov.doc.Kids = []nilsson.Kid{{Name: "grill-x", Issue: 7}}
	o.m.ov.doc.Parked = []nilsson.Parked{{Name: "grill-x", Reason: "later"}}
	if n, _ := o.m.readyToStart(); n != 0 {
		t.Fatalf("ready = %d: grill-x's issue is parked", n)
	}
}

func TestTheBoardShowsAParkedSessionAndItsReason(t *testing.T) {
	o := newOrg(t)
	park(o)
	o.m.ov.doc.Parked = append(o.m.ov.doc.Parked, nilsson.Parked{Name: "gone-long-ago", Machine: "laptop", Reason: "after the release"})
	inTab(o, "idle", true)
	for _, snap := range []bool{true, false} {
		var b strings.Builder
		for _, r := range o.m.ovRows(160, snap) {
			b.WriteString(ansi.Strip(strings.Join(r.lines, "\n")) + "\n")
		}
		for _, w := range []string{"Parked", "spec7-owner", "waits for Monday", "gone-long-ago on laptop", "after the release"} {
			if !strings.Contains(b.String(), w) {
				t.Errorf("snap %t: the board lacks %q:\n%s", snap, w, b.String())
			}
		}
		if strings.Contains(b.String(), "idle, not in Waiting on you") {
			t.Errorf("snap %t: parked reads as idle:\n%s", snap, b.String())
		}
	}
	if why, stuck := o.m.sessionWaits(o.m.ov.doc.Kids[0], owned("idle", o.now), true, pullLine{}); stuck || why != "parked: waits for Monday" {
		t.Errorf("digest: %q %t", why, stuck)
	}
}

func TestNothingIsParkedBeforeTheBoardIsRead(t *testing.T) {
	o := newOrg(t)
	o.m.ov.doc = nil
	if _, ok := o.m.parked("", "spec7-owner"); ok || len(o.m.parkedWork()) != 0 {
		t.Error("parked with no decisions file read")
	}
}

func TestADeadParkedSessionOnAnUnreadMachineIsNotReportedGone(t *testing.T) {
	o := newOrg(t)
	o.m.ov.doc.Parked = []nilsson.Parked{{Name: "spec7-owner", Machine: "laptop", Reason: "later"}}
	o.m.watch.problems = map[string]*problem{}
	for _, at := range []time.Duration{0, time.Hour} {
		r := &round{w: &o.m.watch, now: o.now.Add(at), seen: map[string]bool{}}
		o.m.judgeParked(r, o.m.ov.doc)
		if len(r.due) != 0 {
			t.Errorf("due = %v", r.due)
		}
	}
}

func TestAParkedSessionIsNotNudged(t *testing.T) {
	o := newOrg(t)
	park(o)
	o.m.askJudge = func(context.Context, string, string) (string, error) {
		return `{"verdict":"nudge","text":"run the tests"}`, nil
	}
	o.round.Sessions = []sessions.Session{owned("working", o.now)}
	o.quiet(0, "just worked")
	o.after(15 * time.Minute)
	o.after(time.Minute)
	if got := prompted(o, "spec7-owner"); len(got) != 0 {
		t.Fatalf("sent %q", got)
	}
}

// Its tab is in no file: the watch knows it by having seen the session in it.
func TestADeadParkedSessionInNoFileIsMailedOnce(t *testing.T) {
	o := newOrg(t)
	o.m.ov.doc.Kids = nil
	aside := func(agents ...string) {
		o.m.ov.doc.Parked = []nilsson.Parked{{Name: "davids", Reason: "waits for Monday"}}
		o.m.ov.tabs[""] = []nilsson.Tab{{ID: "w:t9", Pos: 9, Label: "my chat", Status: "idle", Agents: agents}}
	}
	aside("davids")
	o.quiet(0, "running")
	aside()
	o.quiet(time.Minute, "just gone")
	o.tells(10*time.Minute, "parked davids", "agent is gone")
	o.quiet(time.Hour, "told once")
	o.restart()
	aside()
	o.quiet(time.Hour, "told once, also after a restart")
	o.m.ov.doc.Parked = nil
	o.quiet(0, "dropped")
	o.tells(10*time.Minute, `unaccounted tab "my chat"`)
}

func TestAnOpenPromptInAParkedUsersTabIsReported(t *testing.T) {
	o := newOrg(t)
	park(o)
	inTab(o, "idle", true)
	o.m.ov.tabs[""][0].Label, o.m.ov.tabs[""][0].Prompt = "wizard: keys", nilsson.PromptOpen
	o.round.Sessions = []sessions.Session{owned("idle", o.now)}
	o.quiet(0, "just asked")
	o.tells(10*time.Minute, `tab "wizard: keys" waits on the user`)
}

func TestTheDigestShowsAParkedSessionsQuestionAndThatItIsParked(t *testing.T) {
	o := newOrg(t)
	park(o)
	s := owned("idle", o.now)
	s.Log.Decide = "which one?"
	why, stuck := o.m.sessionWaits(o.m.ov.doc.Kids[0], s, true, pullLine{})
	if !stuck || why != `parked: waits for Monday; your answer to "which one?"` {
		t.Errorf("digest: %q %t", why, stuck)
	}
}
