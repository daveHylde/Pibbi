package dash

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

// org is a watching board with no tabs but herr-nilsson's, its sessions as set
// by the test and its state in a file, so start restarts it.
type org struct {
	t         *testing.T
	m         *Model
	h         *fakeHerdr
	f         *fakeRunner
	now       time.Time
	decisions string
	round     sessions.Round

	answer    string // what the judge says
	answerErr error
	system    string   // and what it was told
	prompts   []string // one per call
}

func newOrg(t *testing.T, ss ...sessions.Session) *org {
	o := &org{t: t, now: time.Now(), decisions: filepath.Join(t.TempDir(), "o_r.decisions.json"), round: sessions.Round{Sessions: ss},
		answer: `{"verdict":"escalate","reason":"cannot tell"}`}
	o.start()
	return o
}

func (o *org) start() {
	var clock *time.Time
	o.m, o.f, o.h, clock = watchModel(o.t)
	*clock = o.now
	o.m.now = func() time.Time { return o.now }
	o.m.ov.decisions = o.decisions
	o.m.askJudge = func(_ context.Context, system, prompt string) (string, error) {
		o.system, o.prompts = system, append(o.prompts, prompt)
		return o.answer, o.answerErr
	}
	o.m.ov.doc = &nilsson.Doc{Repo: "o/r", Kids: []nilsson.Kid{{Name: "spec7-owner", Issue: 7, Branch: "feat/7-x", State: "working"}}}
	o.m.ov.tabs = map[string][]nilsson.Tab{"": {}}
	o.m.ov.prs = []gh.OpenPR{}
	o.m.readSessions = func(context.Context, string, []nilsson.Kid, map[string]sessions.Log) sessions.Round { return o.round }
}

// after moves the clock and runs a round, returning the mails it sent.
func (o *org) after(d time.Duration) []string {
	o.t.Helper()
	n := len(sent(o.h))
	o.now = o.now.Add(d)
	drive(o.t, o.m, o.m.watchCmd())
	return sent(o.h)[n:]
}

func (o *org) quiet(d time.Duration, why string) {
	o.t.Helper()
	if got := o.after(d); len(got) != 0 {
		o.t.Fatalf("%s: mailed %q", why, got)
	}
}

// tells expects one mail holding every want.
func (o *org) tells(d time.Duration, wants ...string) string {
	o.t.Helper()
	got := o.after(d)
	if len(got) != 1 {
		o.t.Fatalf("mails = %q, want one", got)
	}
	for _, w := range wants {
		if !strings.Contains(got[0], w) {
			o.t.Errorf("mail %q lacks %q", got[0], w)
		}
	}
	return got[0]
}

// worker is spec7-owner in another workspace, its log last moving at at.
func worker(status string, at time.Time) sessions.Session {
	return sessions.Session{Name: "spec7-owner", Pane: "x:p1", Tab: "#7 thing", Status: status, Branch: "feat/7-x", Head: "aaa",
		LogRead: true, Log: sessions.Log{Progress: at, Tool: "bash: make test", ToolAt: at}}
}

func TestASessionWorkingWithNoProgressIsRaised(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("working", o.now)}
	o.quiet(0, "just worked")
	o.quiet(14*time.Minute, "within the limit")
	o.tells(time.Minute, `from tingfinn: stuck spec7-owner in tab "#7 thing"`, "no progress for 15 min", "bash: make test")
	o.round.Sessions = []sessions.Session{worker("working", o.now)}
	o.quiet(time.Minute, "it went on")
	if len(o.m.watch.problems) != 0 {
		t.Errorf("a solved problem is kept: %v", o.m.watch.problems)
	}
}

func TestACommitOrAPRChangeIsProgress(t *testing.T) {
	o := newOrg(t)
	at := o.now
	o.round.Sessions = []sessions.Session{worker("working", at)}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "fail"}}
	o.quiet(0, "start")
	o.round.Sessions[0].Head = "bbb"
	o.quiet(10*time.Minute, "a commit")
	o.quiet(14*time.Minute, "within the limit of the commit")
	o.m.ov.prs[0].ReviewDecision = "APPROVED"
	o.quiet(time.Minute, "a PR change")
	o.quiet(14*time.Minute, "within the limit of the PR change")
	o.tells(time.Minute, "stuck spec7-owner")
}

func TestASessionWaitingOnItsOwnWorkOrLegitimatelyIsNotRaised(t *testing.T) {
	pr := func(p gh.OpenPR) func(*org) {
		return func(o *org) {
			p.Number, p.HeadRefName = 42, "feat/7-x"
			o.m.ov.prs = []gh.OpenPR{p}
		}
	}
	for name, set := range map[string]func(*org){
		"CI runs":       pr(gh.OpenPR{ChecksState: "pending"}),
		"auto-merge on": pr(gh.OpenPR{AutoMerge: true}),
		"needs-human":   pr(gh.OpenPR{Labels: []string{"needs-human"}}),
		"on the train": func(o *org) {
			pr(gh.OpenPR{})(o)
			o.m.ov.train = &nilsson.Train{Running: true, Queue: []nilsson.Car{{PR: 42}}}
		},
		"the gate held it": func(o *org) {
			pr(gh.OpenPR{})(o)
			o.round.Sessions[0].Log.Gate, o.round.Sessions[0].Log.GatePR = "held", 42
		},
		"upcoming": func(o *org) {
			pr(gh.OpenPR{})(o)
			o.m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 7}}
		},
		"on Waiting on you": func(o *org) {
			pr(gh.OpenPR{})(o)
			o.m.ov.doc.Waiting = []nilsson.Waiting{{Issue: 7, Tab: "you: ask"}}
			o.m.ov.tabs[""] = []nilsson.Tab{{ID: "w:t1", Label: "you: ask", Status: "blocked"}}
		},
		"its subagent runs": func(o *org) {
			pr(gh.OpenPR{})(o)
			o.round.Sessions[0].Log.Jobs = map[string]time.Time{"a": o.now.Add(30 * time.Minute)}
		},
		"the user's own tab": func(o *org) {
			pr(gh.OpenPR{})(o)
			o.m.ov.doc.Yours = []string{"#7 Thing"}
		},
	} {
		for _, status := range []string{"working", "idle"} {
			t.Run(name+" "+status, func(t *testing.T) {
				o := newOrg(t)
				o.round.Sessions = []sessions.Session{worker(status, o.now)}
				set(o)
				o.quiet(0, "start")
				o.quiet(20*time.Minute, name)
			})
		}
	}
}

func TestAnIdleSessionWithAnOpenPRIsRaised(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "fail"}}
	o.quiet(0, "just idle")
	o.quiet(9*time.Minute, "within the limit")
	o.tells(time.Minute, `idle spec7-owner in tab "#7 thing": for 10 min with PR #42 open (CI ✗)`)
}

func TestAPRLeftInAStoppedTrainsQueueDoesNotCountAsWaiting(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x"}}
	o.m.ov.train = &nilsson.Train{Queue: []nilsson.Car{{PR: 42}}}
	o.quiet(0, "just idle")
	o.tells(10*time.Minute, `idle spec7-owner in tab "#7 thing": for 10 min with PR #42 open (ready)`)
}

func TestAnUnansweredDecideIsRaised(t *testing.T) {
	o := newOrg(t)
	s := worker("done", o.now)
	s.Log.Decide, s.Log.DecideAt = "decide: A or B?", o.now
	o.round.Sessions = []sessions.Session{s}
	o.quiet(9*time.Minute, "within the limit")
	o.tells(time.Minute, `undecided spec7-owner`, `"decide: A or B?"`, "unanswered for 10 min")
	// On the user's list it is theirs to answer.
	o.m.ov.doc.Waiting = []nilsson.Waiting{{Issue: 7, What: "A or B?"}}
	o.after(20 * time.Minute)
	if got := strings.Join(mails(o.h)[1:], "\n"); strings.Contains(got, "undecided") {
		t.Errorf("raised while the user has it: %q", got)
	}
}

func TestUnreadMailIsRaised(t *testing.T) {
	o := newOrg(t)
	s := worker("done", o.now)
	s.Unread = o.now
	o.round.Sessions = []sessions.Session{s}
	o.quiet(4*time.Minute, "within the limit")
	o.tells(time.Minute, `unread mail for spec7-owner in tab "#7 thing"`, "for 5 min")
	// A working session holds its mail until its turn ends.
	o = newOrg(t)
	s.Status = "working"
	o.round.Sessions = []sessions.Session{s}
	o.quiet(10*time.Minute, "held until its turn ends")
}

// Mail for a working session waits in its mailbox until the run ends.
func TestUnreadMailOfAWorkingSessionIsNotRaised(t *testing.T) {
	o := newOrg(t)
	s := worker("working", o.now)
	s.Unread = o.now
	o.round.Sessions = []sessions.Session{s}
	o.quiet(0, "start")
	o.quiet(12*time.Minute, "unread")

	o.round.Sessions[0].Status = "idle"
	o.quiet(time.Minute, "just stopped working")
	o.quiet(3*time.Minute, "could not read it for 5 min yet")
	o.tells(time.Minute, `unread mail for spec7-owner`, "for 17 min")
}

func TestAnErrorIsRaisedAtOnce(t *testing.T) {
	o := newOrg(t)
	s := worker("done", o.now)
	s.Machine, s.Log.Error, s.Log.ErrorAt = "Remote", "usage limit reached", o.now
	o.round.Sessions = []sessions.Session{s}
	o.tells(0, `stopped spec7-owner in tab "#7 thing" on Remote`, `"usage limit reached"`)
	// While it works it retries by itself.
	o = newOrg(t)
	s.Status = "working"
	o.round.Sessions = []sessions.Session{s}
	o.quiet(0, "retrying")
}

func TestAnUnsolvedProblemIsRaisedAgainAndBecomesAnIncident(t *testing.T) {
	o := newOrg(t)
	s := worker("done", o.now)
	s.Log.Error, s.Log.ErrorAt = "boom", o.now
	o.round.Sessions = []sessions.Session{s}
	board := func() string { return screenIncidents(o.m) }
	o.tells(0, "stopped spec7-owner")
	o.quiet(14*time.Minute, "before the first follow-up")
	o.tells(time.Minute, "stopped spec7-owner", "told once before, first 15 min ago")
	o.start() // a restarted board keeps the schedule
	o.quiet(29*time.Minute, "before the second follow-up")
	if b := board(); b != "" {
		t.Errorf("an incident after two: %s", b)
	}
	o.tells(time.Minute, "told 2 times before, first 45 min ago")
	if b := board(); strings.Count(b, "\n") != 1 || !strings.Contains(b, "stopped spec7-owner") {
		t.Errorf("no incident on the board after three: %q", b)
	}
	o.quiet(29*time.Minute, "before the third follow-up")
	o.tells(time.Minute, "told 3 times before")
	// The snapshot, another process, reads it from the file.
	snap := New(o.m.c, "o/r", o.decisions, "")
	if b := strings.Join(section(snap.ovRows(200, true), "Incidents"), "\n"); !strings.Contains(b, "stopped spec7-owner") {
		t.Errorf("snapshot incidents = %q", b)
	}
	s.Log.Error = ""
	o.round.Sessions = []sessions.Session{s}
	o.quiet(time.Minute, "solved")
	if b := board(); b != "" {
		t.Errorf("a solved incident stays: %s", b)
	}
}

func TestProblemsOfOneRoundGoOutAsOneMail(t *testing.T) {
	o := newOrg(t)
	a, b := worker("done", o.now), worker("working", o.now.Add(-time.Hour))
	a.Log.Error, a.Log.ErrorAt = "boom", o.now
	b.Name, b.Pane, b.Tab = "", "x:p2", "#8 other"
	o.round.Sessions = []sessions.Session{a, b}
	o.tells(0, "from tingfinn: 2 problems: (1) stopped spec7-owner", `; (2) stuck x:p2 in tab "#8 other"`)
}

func TestStateAndStartTimesSurviveARestart(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("idle", o.now.Add(-time.Hour))}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x"}}
	o.quiet(0, "seen idle for the first time")
	o.start()
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x"}}
	o.tells(10*time.Minute, "idle spec7-owner", "for 10 min")
}

func TestAMachineThatCannotBeReadIsNotJudged(t *testing.T) {
	o := newOrg(t)
	s := worker("working", o.now)
	s.Machine = "Remote"
	o.round.Sessions = []sessions.Session{s}
	o.quiet(0, "start")
	for _, r := range []sessions.Round{
		{Down: map[string]string{"Remote": "no route"}},
		{Down: map[string]string{"machines": "herdr failed"}},
		{Sessions: []sessions.Session{{Machine: "Remote", Name: s.Name, Pane: s.Pane, Tab: s.Tab, Status: "working", Log: s.Log}}, NoLogs: map[string]string{"Remote": "ssh refused"}},
	} {
		o.round = r
		o.quiet(20*time.Minute, "unread")
	}
	if b := screenIncidents(o.m); !strings.Contains(b, "session logs on Remote: ssh refused") {
		t.Errorf("the board does not say what the watch cannot see: %q", b)
	}
	o.round = sessions.Round{Sessions: []sessions.Session{s}}
	o.tells(time.Minute, "stuck spec7-owner", "61 min")
	o.round = sessions.Round{} // it ended
	o.quiet(20*time.Minute, "gone")
}

func TestHerrNilssonsOwnProblemGoesToTheBoard(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{{Name: "herr-nilsson-r", Pane: "w:p1", Tab: "herr-nilsson-r", Status: "idle", LogRead: true,
		Log: sessions.Log{Error: "overloaded", ErrorAt: o.now, Progress: o.now}}}
	o.quiet(0, "his own problem")
	if b := screenIncidents(o.m); !strings.Contains(b, "stopped herr-nilsson-r") {
		t.Errorf("incidents = %q", b)
	}
}

func TestAWaitingItemWhoseTabDisappearsKeepsItsScheduleOverARestart(t *testing.T) {
	const flag = `from tingfinn: not ready in Waiting on you: "Run the wizard" (tab "gone-tab"): its tab does not exist`
	o := newOrg(t)
	start := func(read, there bool) {
		o.m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "gone-tab", Action: "Run the wizard"}}
		o.m.ov.others = nil
		if read {
			o.m.ov.others = map[string][]nilsson.Tab{"": nil}
		}
		if there {
			o.m.ov.others[""] = []nilsson.Tab{{ID: "w:gone", Label: "gone-tab", Status: "blocked", Agents: []string{"x"}}}
		}
	}
	start(true, true)
	o.quiet(3*time.Minute, "tab there")
	start(false, false)
	o.quiet(3*time.Minute, "tab list unread")
	start(true, false)
	o.quiet(time.Minute, "just gone")
	o.tells(3*time.Minute, flag)
	o.start()
	start(false, false)
	o.quiet(3*time.Minute, "restarted, tab list unread")
	start(true, false)
	o.quiet(3*time.Minute, "told before the restart")
	o.tells(10*time.Minute, flag, "told once before")
	start(true, true)
	o.quiet(time.Minute, "back")
	start(true, false)
	o.quiet(time.Minute, "gone again")
	if s := o.tells(2*time.Minute, flag); strings.Contains(s, "before") {
		t.Errorf("a new disappearance counts as the old one: %q", s)
	}
}

func TestAnIdleSessionWhoseOwnSubagentRunsIsNotToldIdle(t *testing.T) {
	o := newOrg(t)
	s := worker("idle", o.now)
	s.Log.Jobs = map[string]time.Time{"a": o.now}
	o.round.Sessions = []sessions.Session{s}
	o.m.ov.tabs[""] = []nilsson.Tab{{ID: "w:t3", Label: "#7 thing", Status: "idle", Agents: []string{"spec7-owner"}}}
	o.quiet(0, "start")
	o.quiet(11*time.Minute, "its subagent runs")
}

func TestWatchFileFaultsAreShown(t *testing.T) {
	o := newOrg(t)
	file := strings.TrimSuffix(o.decisions, ".decisions.json") + ".watch.json"
	if err := os.WriteFile(file, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	o.m.loadWatch()
	if !strings.Contains(o.m.status, "watch file") {
		t.Errorf("unreadable watch file, status %q", o.m.status)
	}
	o.m.status = ""
	if err := os.Mkdir(file+".tmp", 0o755); err != nil {
		t.Fatal(err)
	}
	o.after(0)
	if !strings.Contains(o.m.status, "watch file") {
		t.Errorf("unwritable watch file, status %q", o.m.status)
	}
}

func TestIdleTimeCountsFromWhenItWentIdle(t *testing.T) {
	o := newOrg(t)
	o.m.ov.doc.Kids[0].PR = 42
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "elsewhere"}}
	s := worker("working", time.Time{}) // a log with no entry yet
	o.round.Sessions = []sessions.Session{s}
	o.round.Sessions[0].Kid = &o.m.ov.doc.Kids[0]
	o.quiet(0, "just started")
	o.quiet(14*time.Minute, "its progress counts from when it was first seen")
	o.round.Sessions[0].Status = "idle"
	o.quiet(time.Minute, "just idle")
	o.quiet(9*time.Minute, "within the limit")
	if got := o.told(time.Minute, "spec7-owner"); len(got) != 1 || !strings.Contains(got[0], "idle 10 min with PR #42 open") {
		t.Fatalf("asked %q", got)
	}
}

func TestSessionsKeepTheirProblemsWhileThePRsLoad(t *testing.T) {
	for status, prs := range map[string][]gh.OpenPR{"working": {}, "idle": {{Number: 42, HeadRefName: "feat/7-x"}}} {
		o := newOrg(t)
		o.m.ov.prs = prs
		o.round.Sessions = []sessions.Session{worker(status, o.now)}
		o.quiet(0, "start")
		o.tells(20*time.Minute, "spec7-owner")
		o.start() // the PRs are not read yet
		o.m.ov.prs = nil
		o.quiet(20*time.Minute, status+" while the PRs load")
		o.m.ov.prs = prs
		o.tells(time.Minute, "spec7-owner", "told once before, first 21 min ago")
	}
}

func TestIncidentsAreListedOldestFirst(t *testing.T) {
	o := newOrg(t)
	o.m.loadWatch()
	for key, since := range map[string]time.Duration{"c": 0, "b": 0, "a": time.Minute} {
		o.m.watch.problems[key] = &problem{Since: o.now.Add(since), Text: "problem " + key, Told: incidentAfter}
	}
	for _, got := range []string{screenIncidents(o.m), strings.Join(section(o.m.ovRows(130, true), "Incidents"), "\n")} {
		b, c, a := strings.Index(got, "problem b"), strings.Index(got, "problem c"), strings.Index(got, "problem a")
		if b < 0 || b > c || c > a {
			t.Errorf("incidents = %s", got)
		}
	}
}

func TestARoundIsReadOnceAtATimeAndNotJudgedWhenHerdrFails(t *testing.T) {
	o := newOrg(t)
	s := worker("working", o.now.Add(-time.Hour))
	o.round.Sessions = []sessions.Session{s}
	cmd := o.m.watchCmd() // reading
	if o.m.watchCmd() != nil {
		t.Error("a second read started beside the first")
	}
	o.m.ov.herdrErr = map[string]string{"": "herdr failed"}
	drive(t, o.m, cmd)
	if got := sent(o.h); len(got) != 0 {
		t.Errorf("judged without this machine's tabs: %q", got)
	}
}

func TestATabProblemIsKeptWhileItsMachineCannotBeRead(t *testing.T) {
	o := newOrg(t)
	o.m.ov.tabs["Remote"] = []nilsson.Tab{{ID: "w:t9", Label: "stray", Status: "idle"}}
	o.quiet(0, "start")
	o.tells(8*time.Minute, `unaccounted tab "stray" on Remote`)
	tabs := o.m.ov.tabs["Remote"]
	delete(o.m.ov.tabs, "Remote")
	o.m.ov.herdrErr = map[string]string{"Remote": "no route"}
	o.quiet(5*time.Minute, "unreachable")
	o.m.ov.tabs["Remote"], o.m.ov.herdrErr = tabs, map[string]string{}
	o.quiet(time.Minute, "back, and told 6 min ago")
	o.tells(9*time.Minute, "told once before, first 15 min ago")
}

// A merge order the ready gate noted in the train's state dir is a wait that
// ends by itself, and only for as long as the note is there.
func TestANotedMergeOrderWaitIsLegitimateOnlyWhileTheNoteExists(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	o := newOrg(t)
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pass"}}
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	o.round.Sessions[0].Log.Gate, o.round.Sessions[0].Log.GatePR = "waiting", 42
	path := note(t, "o/r", 42, "after #9 (shares a.go)")
	if got := o.after(0); len(got) != 0 {
		t.Fatalf("raised at once: %q", got)
	}
	if got := o.after(time.Hour); len(got) != 0 {
		t.Fatalf("raised while the note exists: %q", got)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := o.after(time.Hour); !strings.Contains(strings.Join(got, "\n"), "idle") {
		t.Fatalf("not raised once the note is gone: %q", got)
	}
}

// The train freshens a note each time it can check it: one nothing has checked
// for 15 minutes is no wait that ends by itself.
func TestANoteNothingChecksStopsBeingAWait(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	o := newOrg(t)
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pass"}}
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	path := note(t, "o/r", 42, "after #9 (shares a.go)")
	o.after(0)
	old := time.Now().Add(-16 * time.Minute)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	if got := o.after(time.Hour); !strings.Contains(strings.Join(got, "\n"), "idle") {
		t.Fatalf("not raised for a note 16 minutes old: %q", got)
	}
}

// note writes the ready gate's note of pr's merge-order wait, as the gate does.
func note(t *testing.T, repo string, pr int, after string) string {
	t.Helper()
	path := filepath.Join(nilsson.TrainDir(repo), fmt.Sprintf("waiting-%d", pr))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(after+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAHungSubagentIsRaisedWithWhatTheSessionWaitsFor(t *testing.T) {
	o := newOrg(t)
	s := worker("working", o.now)
	s.Log.Jobs = map[string]time.Time{"wf_0a1b2c": o.now, "3e8d-1": o.now}
	s.Log.ChildAt = o.now.Add(10 * time.Minute)
	o.round.Sessions = []sessions.Session{s}
	o.quiet(69*time.Minute, "its subagent wrote within the hour")
	o.tells(time.Minute, "stuck spec7-owner", "; no report from 3e8d-1 (started 70 min ago), wf_0a1b2c (started 70 min ago), its subagents silent for 60 min")
}

// stacked is spec7-owner's own PR, on CI, and its stacked draft with failing CI.
func stacked() []gh.OpenPR {
	return []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pending"}, {Number: 43, HeadRefName: "feat/7-y", ChecksState: "fail"}}
}

func TestAPRWaitingRightlyDoesNotHideAnotherThatNeedsWork(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	o.m.ov.prs = stacked()
	o.quiet(0, "just idle")
	o.tells(10*time.Minute, `idle spec7-owner in tab "#7 thing": for 10 min with PR #43 open (CI ✗)`)
	if got := sent(o.h); strings.Contains(got[len(got)-1], "#42") {
		t.Errorf("mail about the PR on CI: %q", got[len(got)-1])
	}
}

func TestAnIdleMailNamesEveryPRThatNeedsWork(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	o.m.ov.prs = stacked()
	o.m.ov.prs[0].ChecksState = "pass"
	o.quiet(0, "just idle")
	o.tells(10*time.Minute, `with PR #42 open (CI ✓), PR #43 open (CI ✗)`)
}

func TestAWorkingSessionIsStuckUnlessEveryPRWaitsRightly(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("working", o.now)}
	o.m.ov.prs = stacked()
	o.quiet(0, "start")
	o.tells(15*time.Minute, "stuck spec7-owner")
}

func TestAChangeOfAnyOfItsPRsIsProgress(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("working", o.now)}
	o.m.ov.prs = stacked()
	o.quiet(0, "start")
	o.m.ov.prs[1].ReviewDecision = "APPROVED"
	o.quiet(10*time.Minute, "the draft changed")
	o.quiet(14*time.Minute, "within the limit of the draft's change")
	o.tells(time.Minute, "stuck spec7-owner")
}

// The user is asked about one PR: the other still needs work.
func TestAWaitingRowAboutOnePRLeavesTheOthersJudged(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	o.m.ov.prs = stacked()
	o.m.ov.prs[0] = gh.OpenPR{Number: 42, HeadRefName: "other", ChecksState: "fail"}
	o.m.ov.doc.Kids[0].PR = 42
	o.m.ov.doc.Waiting = []nilsson.Waiting{{PR: 42, Tab: "you: ask"}}
	o.m.ov.tabs[""] = []nilsson.Tab{{ID: "w:t1", Label: "you: ask", Status: "blocked"}}
	o.quiet(0, "just idle")
	o.tells(10*time.Minute, `with PR #43 open (CI ✗)`)
}

// prSession gives the PR to the session the sessions file lists it on, so
// another whose tab names it has none; nor has a session of that name elsewhere.
func TestAPROfAnotherSessionIsNotCredited(t *testing.T) {
	o := newOrg(t)
	other := worker("idle", o.now)
	other.Machine, other.Branch = "Remote", ""
	named := sessions.Session{Name: "review", Pane: "x:p2", Tab: "review #42", Status: "idle", LogRead: true, Log: sessions.Log{Progress: o.now}}
	o.round.Sessions = []sessions.Session{other, named}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "fail"}}
	o.quiet(0, "just idle")
	o.quiet(10*time.Minute, "not theirs")
}

func TestTheGateHoldingOnePRIsNotForgottenAtTheNext(t *testing.T) {
	o := newOrg(t)
	s := worker("idle", o.now)
	s.Log.Gates = map[int]string{42: "held", 43: "queued"}
	o.round.Sessions = []sessions.Session{s}
	o.m.ov.prs = stacked()
	o.m.ov.prs[0].ChecksState = "pass"
	o.quiet(0, "just idle")
	o.tells(10*time.Minute, `for 10 min with PR #43 open (CI ✗)`)
	if got := sent(o.h); strings.Contains(got[len(got)-1], "#42") {
		t.Errorf("mail about the held PR: %q", got[len(got)-1])
	}
}

// The dispatcher writes owners for its own sessions, on this machine.
func TestAnOwnersEntryIsNotCreditedToASameNamedSessionElsewhere(t *testing.T) {
	o := newOrg(t)
	o.m.ov.doc.Kids = []nilsson.Kid{{Name: "spec7-owner", Machine: "laptop"}, {Name: "spec7-owner", State: "done"}}
	o.m.ov.doc.Owners = map[int]string{42: "spec7-owner"}
	who, mc := o.m.prHolder(gh.OpenPR{Number: 42, HeadRefName: "other"}, o.m.prSet())
	if who != "spec7-owner" || mc != "" {
		t.Errorf("holder = %q on %q, want spec7-owner here", who, mc)
	}
}

func TestTheNoOpenPRMailNamesUnreportedWork(t *testing.T) {
	o := newOrg(t)
	s := owned("idle", o.now)
	s.Log.Jobs = map[string]time.Time{"wf_0a1b2c": o.now.Add(-2 * time.Hour)}
	o.round.Sessions = []sessions.Session{s}
	inTab(o, "idle", true)
	o.quiet(0, "just idle")
	o.tells(10*time.Minute, "no open PR, not in Waiting on you; no report from wf_0a1b2c (started 130 min ago)")
}

func TestADraftUnmovedForADayIsRaisedOnceForEachFullDay(t *testing.T) {
	const day = 24 * time.Hour
	o := newOrg(t)
	at := o.now
	prs := []gh.OpenPR{
		{Number: 42, HeadRefName: "feat/7-x", IsDraft: true, Moved: at},
		{Number: 43, HeadRefName: "feat/999-nobody", IsDraft: true, Moved: at},
		{Number: 44, HeadRefName: "feat/998-ready", Moved: at},
	}
	o.m.ov.prs = prs
	o.quiet(0, "just moved")
	o.quiet(day-time.Minute, "not a day yet")
	got := o.tells(time.Minute,
		"draft PR #42 (spec7-owner) has not moved for 1 day(s): land it or close it",
		"draft PR #43 (needs an owner) has not moved for 1 day(s): land it or close it")
	if strings.Contains(got, "#44") {
		t.Errorf("a PR that is no draft is raised: %q", got)
	}
	o.quiet(time.Hour, "told for this day")
	o.m.ov.prs = nil
	o.quiet(time.Minute, "the PRs cannot be read")
	o.start() // and are not read yet after a restart
	o.m.ov.prs = nil
	o.quiet(time.Minute, "the PRs load")
	o.m.ov.prs = prs
	o.quiet(time.Minute, "not told twice across an unread list")
	o.tells(day-63*time.Minute, "#42 (spec7-owner) has not moved for 2 day(s)", "#43")
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", IsDraft: true, Moved: o.now}}
	o.quiet(time.Hour, "it moved")
	if len(o.m.watch.problems) != 0 {
		t.Errorf("a solved problem is kept: %v", o.m.watch.problems)
	}
}

// draftRead is the answer to the read of the open PRs: the draft #42, opened at
// at, closing #7 of repo.
func draftRead(at time.Time, repo string) string {
	return fmt.Sprintf(`{"data":{"repository":{"nameWithOwner":"o/r","pullRequests":{"nodes":[{"number":42,"isDraft":true,"createdAt":%q,`+
		`"closingIssuesReferences":{"nodes":[{"number":7,"id":"I_7","repository":{"nameWithOwner":%q}}]}}]}}}}`,
		at.Format(time.RFC3339), repo)
}

// reload moves the clock and reads GitHub again, returning the mails sent about drafts.
func (o *org) reload(d time.Duration) (drafts []string) {
	o.t.Helper()
	n := len(sent(o.h))
	o.now = o.now.Add(d)
	key(o.t, o.m, "r")
	o.after(0)
	for _, mail := range sent(o.h)[n:] {
		if strings.Contains(mail, "draft PR #") {
			drafts = append(drafts, mail)
		}
	}
	return drafts
}

func TestADraftIsNotJudgedOnAListTheLastReadDidNotBring(t *testing.T) {
	o := newOrg(t)
	o.f.canned[openPRsPrefix] = draftRead(o.now.Add(-25*time.Hour), "o/r")
	told := func(got []string, days int) {
		t.Helper()
		if want := fmt.Sprintf("has not moved for %d day(s)", days); len(got) != 1 || !strings.Contains(got[0], want) {
			t.Fatalf("mails = %q, want %q", got, want)
		}
	}
	told(o.reload(0), 1)
	o.f.fail = openPRsPrefix
	if got := o.reload(time.Hour); len(got) != 0 {
		t.Fatalf("a failed read told %q", got)
	}
	o.f.fail = ""
	if got := o.reload(time.Hour); len(got) != 0 {
		t.Fatalf("a failed read forgot what was told: %q", got)
	}
	o.f.fail = openPRsPrefix
	if got := o.reload(24 * time.Hour); len(got) != 0 {
		t.Fatalf("judged on the list of an earlier read: %q", got)
	}
	o.f.fail = ""
	told(o.reload(0), 2)
}

func TestADraftIsJudgedOnAListThatCameWithALabelError(t *testing.T) {
	o := newOrg(t)
	o.f.canned[openPRsPrefix] = draftRead(o.now.Add(-25*time.Hour), "o/x")
	o.f.fail = "api graphql -f query=query($ids"
	got := o.reload(0)
	if o.m.ov.prsErr == "" {
		t.Fatal("the labels were read")
	}
	if len(got) != 1 || !strings.Contains(got[0], "has not moved for 1 day(s)") {
		t.Errorf("mails = %q", got)
	}
}

func TestAParkedSessionsStaleDraftIsRaised(t *testing.T) {
	stray := sessions.Session{Name: "stray-fix", Pane: "x:p2", Tab: "stray", Status: "idle", Branch: "feat/7-x"}
	for name, c := range map[string]struct {
		parked   string
		kids     []nilsson.Kid
		sessions []sessions.Session
	}{
		"in the sessions file":           {parked: "stray-fix", kids: []nilsson.Kid{{Name: "stray-fix", Issue: 7, State: "working"}}},
		"live, in no file":               {parked: "stray-fix", sessions: []sessions.Session{stray}},
		"a spec session, gone, no entry": {parked: "spec7-owner"},
	} {
		t.Run(name, func(t *testing.T) {
			o := newOrg(t)
			o.m.ov.doc.Kids = c.kids
			o.m.ov.doc.Parked = []nilsson.Parked{{Name: c.parked, Reason: "waits for the user"}}
			o.round.Sessions = c.sessions
			o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", IsDraft: true, Moved: o.now.Add(-24 * time.Hour)}}
			got := o.after(0)
			want := "draft PR #42 (" + c.parked + ", parked) has not moved for 1 day(s)"
			if !slices.ContainsFunc(got, func(mail string) bool { return strings.Contains(mail, want) }) {
				t.Errorf("mails = %q, want %q", got, want)
			}
		})
	}
}

// screenIncidents is the incident texts of the screen's Priority board, one per
// line, in board order.
func screenIncidents(m *Model) string {
	var b strings.Builder
	for _, r := range sectionRows(m.ovRows(300, false), "Priority board") {
		marks := r.marks
		if strings.HasPrefix(r.key, "incident:") || strings.HasPrefix(r.key, "no-logs:") {
			marks = r.full
		}
		for _, kv := range marks {
			if kv[0] == "incident" {
				b.WriteString(kv[1] + "\n")
			}
		}
	}
	return b.String()
}
