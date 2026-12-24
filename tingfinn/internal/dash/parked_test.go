package dash

import (
	"context"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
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
	text := func(snap bool) string {
		var b strings.Builder
		for _, r := range o.m.ovRows(160, snap) {
			b.WriteString(ansi.Strip(strings.Join(r.lines, "\n")) + "\n")
			for _, mark := range r.marks {
				b.WriteString(mark[0] + " " + mark[1] + "\n")
			}
		}
		if strings.Contains(b.String(), "idle, not in Waiting on you") {
			t.Errorf("snap %t: parked reads as idle:\n%s", snap, b.String())
		}
		return b.String()
	}
	// The snapshot lists them; the screen marks their lines ⏸, the reason in i.
	for snap, wants := range map[bool][]string{
		true:  {"Parked", "spec7-owner", "waits for Monday", "gone-long-ago on laptop", "after the release"},
		false: {"#7 thing", "[7] ⏸", "spec7-owner: waits for Monday", "gone-long-ago on laptop", "gone-long-ago on laptop: after the release"},
	} {
		got := text(snap)
		for _, w := range wants {
			if !strings.Contains(got, w) {
				t.Errorf("snap %t: the board lacks %q:\n%s", snap, w, got)
			}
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

// linesWith are the board's lines holding s.
func linesWith(got, s string) string {
	var out []string
	for _, l := range strings.Split(got, "\n") {
		if strings.Contains(l, s) {
			out = append(out, l)
		}
	}
	return strings.Join(out, "\n")
}

// A parked session has ⏸ instead of its status mark, and its reason in i, also
// when an item that waits on the user shows its tab.
func TestTheBoardMarksAParkedSession(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Parked = []nilsson.Parked{{Name: "spec3117-owner", Reason: "waits for Monday"}}
	got := priorityText(m)
	if l := linesWith(got, "#3117"); !strings.Contains(l, "[4] ⏸") || strings.Contains(l, "○") {
		t.Errorf("#3117 = %q\n%s", l, got)
	}
	if strings.Contains(got, "Parked") {
		t.Errorf("the section is left:\n%s", got)
	}
	if s := iText(t, m, 3117); !strings.Contains(s, "spec3117-owner: waits for Monday") {
		t.Errorf("i lacks the reason: %s", s)
	}
	m.ov.doc.Waiting = []nilsson.Waiting{{Action: "choose", Issue: 3117, Tab: "spec3117-owner"}}
	got = priorityText(m)
	if l := linesWith(got, "#3117"); !strings.Contains(l, "▶") || !strings.Contains(l, "[4] ⏸") {
		t.Errorf("#3117 with an item = %q\n%s", l, got)
	}
}

// A parked session with no tab is on its issue's line; only one whose issue is
// unknown or has no line is a No issue line, so that it can be seen and dropped.
func TestAParkedSessionWithoutATabIsOnItsIssuesLine(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Kids = append(m.ov.doc.Kids,
		nilsson.Kid{Name: "spec4000-owner", Issue: 4000, Title: "Stray fix", State: "working"},
		nilsson.Kid{Name: "kc-second", Issue: 3117, Title: "Second pass", State: "working"},
		nilsson.Kid{Name: "secrets-spec", Issue: 2481, Title: "Secrets spec", State: "working"})
	m.ov.doc.Parked = []nilsson.Parked{
		{Name: "spec4000-owner", Reason: "no hurry"},
		{Name: "spec4200-owner", Reason: "in no file"},
		{Name: "kc-second", Reason: "one at a time"},
		{Name: "secrets-spec", Reason: "waits for its ticket"},
		{Name: "spec9999-owner", Reason: "no line"},
		{Name: "gone-long-ago", Machine: "laptop", Reason: "after the release"},
		{Name: "grill-ws", Reason: "later"},
	}
	got := priorityText(m)
	at := strings.Index(got, "Urgent ·")
	noIssue, levels := got[:at], got[at:]
	for _, want := range []string{"spec9999-owner", "gone-long-ago on laptop", "grill wizard-sessions"} {
		if l := linesWith(noIssue, want); !strings.Contains(l, "⏸") {
			t.Errorf("No issue lacks %q with ⏸:\n%s", want, got)
		}
	}
	for _, not := range []string{"Stray fix", "spec4200", "Second pass", "Secrets spec"} {
		if strings.Contains(noIssue, not) {
			t.Errorf("No issue has %q:\n%s", not, noIssue)
		}
	}
	// The cell is the live session's where there is one, with ⏸ after it.
	for n, cell := range map[int]string{4000: "no tab ⏸", 4200: "no tab ⏸", 3117: "[4] ○ ⏸", 2481: "[1] ✓ ⏸"} {
		if l := linesWith(levels, fmt.Sprintf("#%d", n)); !strings.Contains(l, cell) {
			t.Errorf("#%d lacks %q: %q\n%s", n, cell, l, got)
		}
	}
	for n, why := range map[int]string{4000: "no hurry", 4200: "in no file", 3117: "one at a time", 2481: "waits for its ticket"} {
		if s := iText(t, m, n); !strings.Contains(s, why) {
			t.Errorf("i of #%d lacks the reason: %s", n, s)
		}
	}
	m.w, m.h = 200, 60
	m.ovRebuild()
	k := slices.IndexFunc(m.rows, func(r ovRow) bool { return r.key == "parked:laptop/gone-long-ago" })
	if k < 0 || m.rows[k].agent != "gone-long-ago" {
		t.Fatalf("no line to write to: %d", k)
	}
	m.cur = k
	key(t, m, "i")
	if s := ansi.Strip(m.View()); !strings.Contains(s, "after the release") {
		t.Errorf("i lacks the reason:\n%s", s)
	}
}

// A ticket's parked session is on its spec's line, also behind another session.
func TestATicketsParkedSessionIsOnItsSpecsLine(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Parked = []nilsson.Parked{{Name: "spec3174-owner", Reason: "waits for the node"}}
	got := priorityText(m)
	if l := linesWith(got, "#2481"); !strings.Contains(l, "[1] ✓ ⏸") {
		t.Errorf("#2481 = %q\n%s", l, got)
	}
	if s := iText(t, m, 2481); !strings.Contains(s, "spec3174-owner: waits for the node") {
		t.Errorf("i lacks the reason: %s", s)
	}
}

// A parked session that is one of several agents in a tab marks that tab's
// line, and gets no "no tab" line of its own, also when the sessions file has
// both agents; the snapshot still lists it.
func TestAParkedSecondAgentOfATabMarksItsLine(t *testing.T) {
	for _, listed := range []bool{false, true} {
		m := boardModel(t)
		before := priorityText(m)
		l := linesWith(before, "#3117")
		for mc, tabs := range m.ov.tabs {
			for i := range tabs {
				if strings.Contains(l, fmt.Sprintf("[%d]", tabs[i].Pos)) && mc == "" {
					tabs[i].Agents = append(tabs[i].Agents, "grill-second")
				}
			}
		}
		if listed {
			m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "grill-second", State: "working"})
		}
		m.ov.doc.Parked = []nilsson.Parked{{Name: "grill-second", Reason: "waits for Monday"}}
		got := priorityText(m)
		if l := linesWith(got, "#3117"); !strings.Contains(l, "⏸") {
			t.Errorf("listed %v: #3117 lacks ⏸: %q\n%s", listed, l, got)
		}
		if strings.Contains(got, "grill-second") || strings.Contains(got, "no tab ⏸") {
			t.Errorf("listed %v: a line of its own:\n%s", listed, got)
		}
		if s := iText(t, m, 3117); !strings.Contains(s, "grill-second: waits for Monday") {
			t.Errorf("listed %v: i lacks the reason: %s", listed, s)
		}
		if s := snapshotText(m); listed && !strings.Contains(s, "grill-second (no tab)") {
			t.Errorf("the snapshot lost the session:\n%s", s)
		}
	}
}

// A parked second agent of a tab that works on another issue than the tab's
// stands on that issue's line, whether or not the sessions file has it.
func TestAParkedSecondAgentOnAnotherIssueIsOnThatLine(t *testing.T) {
	for _, listed := range []bool{false, true} {
		m := boardModel(t)
		l := linesWith(priorityText(m), "#3117")
		for i, tab := range m.ov.tabs[""] {
			if strings.Contains(l, fmt.Sprintf("[%d]", tab.Pos)) {
				m.ov.tabs[""][i].Agents = append(tab.Agents, "spec3130-owner")
			}
		}
		m.ov.board = append(m.ov.board, forge.Issue{Number: 3130, Title: "Another issue", Open: true})
		if listed {
			m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "spec3130-owner", Issue: 3130, State: "working"})
		}
		m.ov.doc.Parked = []nilsson.Parked{{Name: "spec3130-owner", Reason: "waits for Monday"}}
		got := priorityText(m)
		if l := linesWith(got, "#3130"); !strings.Contains(l, "no tab ⏸") {
			t.Errorf("listed %v: #3130 lacks its parked session: %q\n%s", listed, l, got)
		}
	}
}
