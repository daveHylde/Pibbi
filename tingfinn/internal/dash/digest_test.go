package dash

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

const digestLead = "from tingfinn: digest"

// digestOrg is an org whose herr-nilsson runs and whose board is set by set,
// again after every restart.
type digestOrg struct {
	*org
	set    func(*Model)
	stalls int
}

// stall puts a new row with no recorded wait on the board right after a look, so
// that it stands stuck at the next one and a digest goes out.
func (o *digestOrg) stall() {
	o.t.Helper()
	o.stalls++
	o.m.ov.doc.Upcoming = append(o.m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 900 + o.stalls, What: fmt.Sprintf("#%d stall", 900+o.stalls)})
	o.none(0, "no look is due yet")
}

func newDigestOrg(t *testing.T, set func(*Model)) *digestOrg {
	o := &digestOrg{org: newOrg(t), set: set}
	o.fill()
	return o
}

func (o *digestOrg) fill() {
	o.m.ov.doc.Kids = nil
	o.m.ov.tabs[""] = []nilsson.Tab{{ID: "w:t1", Pos: 1, Label: "herr-nilsson-r", Status: "idle", Agents: []string{"herr-nilsson-r"}}}
	if o.set != nil {
		o.set(o.m)
	}
}

func (o *digestOrg) restart() {
	o.start()
	o.fill()
}

// digests moves the clock and returns the digests that sent.
func (o *digestOrg) digests(d time.Duration) []string {
	o.t.Helper()
	var out []string
	for _, s := range o.after(d) {
		if strings.HasPrefix(s, digestLead) {
			out = append(out, s)
		}
	}
	return out
}

func (o *digestOrg) none(d time.Duration, why string) {
	o.t.Helper()
	if got := o.digests(d); len(got) != 0 {
		o.t.Fatalf("%s: digest %q", why, got)
	}
}

// quietly expects the next digest, sent for a stall, not to name ref as moved:
// that no digest goes out no longer shows that nothing moved.
func (o *digestOrg) quietly(why, ref string) {
	o.t.Helper()
	o.stall()
	got := o.digest(30 * time.Minute)
	moved, _, _ := strings.Cut(got, "Did not move")
	if strings.Contains(moved, ref) {
		o.t.Errorf("%s:\n%s", why, got)
	}
}

func (o *digestOrg) digest(d time.Duration, wants ...string) string {
	o.t.Helper()
	got := o.digests(d)
	if len(got) != 1 {
		o.t.Fatalf("digests = %q, want one", got)
	}
	for _, w := range wants {
		if !strings.Contains(got[0], w) {
			o.t.Errorf("digest lacks %q:\n%s", w, got[0])
		}
	}
	// A stall has done its work once one went out.
	o.m.ov.doc.Upcoming = slices.DeleteFunc(o.m.ov.doc.Upcoming, func(u nilsson.Upcoming) bool { return u.Issue > 900 })
	return got[0]
}

func (o *digestOrg) orders(text string) {
	o.t.Helper()
	if err := os.WriteFile(nilsson.OrdersPath(o.decisions), []byte(text), 0o600); err != nil {
		o.t.Fatal(err)
	}
}

// running puts spec7-owner on the board, its tab and session as given.
func running(o *digestOrg, s sessions.Session) {
	o.set = func(m *Model) {
		m.ov.doc.Kids = []nilsson.Kid{{Name: "spec7-owner", Issue: 7, Title: "Fix login", Branch: "feat/7-x", Tab: s.Tab, State: "working"}}
		s.Kid = &m.ov.doc.Kids[0]
		m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t2", Pos: 2, Label: s.Tab, Status: s.Status, Agents: []string{"spec7-owner"}})
		o.round = sessions.Round{Sessions: []sessions.Session{s}}
	}
	o.fill()
}

func TestADigestSaysWhatMovedWhatDidNotAndWhatItWaitsOn(t *testing.T) {
	o := newDigestOrg(t, nil)
	s := worker("working", o.now)
	s.Log.Jobs = map[string]time.Time{"a": o.now.Add(2 * time.Hour)} // no stuck alert
	running(o, s)
	o.m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 8, Short: "Export reports"}, {Issue: 9, Short: "Import", WaitsFor: "the schema"}}
	o.none(0, "the first look is what the next one compares against")
	o.round.Sessions[0].Head = "bbb"
	o.none(29*time.Minute, "before 30 minutes")
	got := o.digest(time.Minute, "#7 Fix login: new commits", "#8 Export reports", "#9 Import", "the schema")
	did, not, ok := strings.Cut(got, "Did not move")
	if !ok || !strings.Contains(did, "#7") || !strings.Contains(not, "#8") || strings.Contains(did, "#8") {
		t.Errorf("items under the wrong heading:\n%s", got)
	}
	if !strings.Contains(not, "nothing recorded") {
		t.Errorf("an item with no recorded wait does not say so:\n%s", got)
	}
}

func TestNoDigestWhenNothingChangedAndNothingIsStuck(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) {
		m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 later", After: []nilsson.After{{Issue: 5, On: "merge"}}}}
		m.ov.doc.Waiting = []nilsson.Waiting{{Issue: 10, Tab: "you: ask", Action: "Pick a name"}}
		m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t3", Label: "you: ask", Status: "blocked"})
	})
	o.none(0, "baseline")
	for range 6 {
		o.none(30*time.Minute, "every item has a recorded wait")
	}
	// The waits show once something else sends one.
	o.m.ov.doc.Upcoming = append(o.m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 11, What: "#11 new", Gate: "Priority"})
	o.stall()
	o.digest(30*time.Minute, "#11 new: new on upcoming", "after #5 merge", "the user: Pick a name")
}

func TestMovementAloneIsNotMailedAndGoesWithTheNextStuckItem(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) {
		m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 8, What: "#8 Export", WaitsFor: "the schema"}}
	})
	o.none(0, "baseline")
	sent := o.now
	o.m.ov.doc.Upcoming = append(o.m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 9, What: "#9 Import", Gate: "Priority"})
	for range 4 {
		o.none(30*time.Minute, "only movement")
	}
	// An item that is new and then stands still is stuck, moved or not.
	o.m.ov.doc.Upcoming = append(o.m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 10, What: "#10 Print"})
	o.none(30*time.Minute, "new at this check")
	got := o.digest(30*time.Minute, "digest since "+clockTime(sent)+"\n",
		"- #9 Import: new on upcoming", "- #10 Print: new on upcoming", "- #10 Print (30m): nothing recorded")
	if strings.Count(got, "digest since") != 1 {
		t.Errorf("mail = %s", got)
	}
	sent = o.now
	got = o.digest(30*time.Minute, "digest since "+clockTime(sent)+"\n", "#10 Print (1h)")
	if strings.Contains(got, "Moved:") {
		t.Errorf("movement told twice:\n%s", got)
	}
}

func TestWhatLeftTheBoardInSilenceDoesNotPileUp(t *testing.T) {
	row := func(n int) nilsson.Upcoming {
		return nilsson.Upcoming{Issue: n, What: fmt.Sprintf("#%d x", n), Gate: "Priority"}
	}
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{row(8)} })
	o.none(0, "baseline")
	for i := range 40 {
		o.m.ov.doc.Upcoming = []nilsson.Upcoming{row(100 + i)}
		o.none(12*time.Hour, "only movement")
	}
	// What was on the board when the last one went out, and what is on it now.
	if n := len(o.m.watch.digest.Items); n != 2 {
		t.Errorf("%d items kept", n)
	}
}

func TestBeingBusyIsNotMoving(t *testing.T) {
	o := newDigestOrg(t, nil)
	s := worker("working", o.now)
	running(o, s)
	o.none(0, "baseline")
	busy := func() { o.round.Sessions[0].Log.Progress = o.now.Add(30 * time.Minute) }
	busy()
	o.none(30*time.Minute, "at work for half an hour")
	busy()
	o.digest(30*time.Minute, "Did not move", "#7 Fix login (1h)", "at work, no commit or PR change")
}

func TestAnItemThatStaysStuckComesBackLessAndLess(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import"}} })
	o.none(0, "baseline")
	o.digest(30*time.Minute, "#9 Import (30m): nothing recorded")
	o.digest(30*time.Minute, "#9 Import (1h)")
	o.none(30*time.Minute, "1h30")
	o.digest(30*time.Minute, "#9 Import (2h)")
	for range 3 {
		o.none(30*time.Minute, "between 2h and 4h")
	}
	o.digest(30*time.Minute, "#9 Import (4h)")
	for range 7 {
		o.none(30*time.Minute, "between 4h and 8h")
	}
	o.digest(30*time.Minute, "#9 Import (8h)")
	for range 7 {
		o.none(30*time.Minute, "between 8h and 12h")
	}
	o.digest(30*time.Minute, "#9 Import (12h)")
	// Between its turns a digest sent for something else still names it, in short.
	o.m.ov.doc.Upcoming = append(o.m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 11, What: "#11 new", Gate: "Priority"})
	o.stall()
	if got := o.digest(30*time.Minute, "Still standing, told before: #9 (12h)"); strings.Contains(got, "- #9 Import (") {
		t.Errorf("told in full before its turn:\n%s", got)
	}
	// Recording what it waits on ends it.
	o.m.ov.doc.Upcoming[0].WaitsFor = "the schema"
	o.stall()
	o.digest(30*time.Minute, "#9 Import: now waits on ← the schema")
	for range 4 {
		o.none(30*time.Minute, "recorded")
	}
}

func TestADigestSurvivesARestart(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import"}} })
	o.none(0, "baseline")
	o.restart()
	o.none(20*time.Minute, "a restart sends none early")
	o.digest(10*time.Minute, "#9 Import (30m)")
	o.restart()
	o.none(time.Minute, "a restart sends none twice")
	o.digest(29*time.Minute, "#9 Import (1h)")
}

func TestTheDigestIsRecordedBeforeItIsSent(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import"}} })
	o.none(0, "baseline")
	o.now = o.now.Add(31 * time.Minute)
	o.m.watch.readAt = o.now
	if o.m.judge() == nil {
		t.Fatal("nothing to send")
	} // the board dies before the mail goes
	o.restart()
	o.none(time.Minute, "the digest was recorded as sent")
}

func TestADigestThatCannotBeSentGoesAgain(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import"}} })
	o.none(0, "baseline")
	o.h.fail = "agent prompt herr-nilsson-r"
	o.after(30 * time.Minute)
	o.h.fail = ""
	o.none(30*time.Second, "too soon after a failure")
	o.digest(time.Minute, "#9 Import (31m)")
	o.none(20*time.Minute, "sent")
}

func TestNoDigestToAHerrNilssonWhoIsNotRunning(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import"}} })
	o.none(0, "baseline")
	tabs := o.m.ov.tabs[""]
	o.m.ov.tabs[""] = []nilsson.Tab{}
	o.none(40*time.Minute, "he is not running")
	o.m.ov.tabs[""] = tabs
	o.digest(time.Minute, "#9 Import (41m)")
}

func TestNoDigestBeforeThePRsAreRead(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import"}} })
	o.none(0, "baseline")
	o.m.ov.prs = nil
	o.none(40*time.Minute, "still loading")
	o.m.ov.prsErr = "gh failed"
	o.digest(time.Minute, "#9 Import")
}

func TestADigestFollowsAnItemFromUpcomingToItsPR(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) {
		m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 7, What: "#7 Fix login", WaitsFor: "later"}}
	})
	o.none(0, "baseline")
	upcoming := o.m.ov.doc.Upcoming
	running(o, worker("working", o.now.Add(30*time.Minute)))
	o.m.ov.doc.Upcoming = upcoming
	o.stall()
	if got := o.digest(30*time.Minute, "#7 Fix login: session started"); strings.Count(got, "#7") != 1 {
		t.Errorf("one item twice:\n%s", got)
	}
	o.round.Sessions[0].Log.Progress = o.now.Add(30 * time.Minute)
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pending"}}
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: PR #42 opened")
	o.none(30*time.Minute, "it waits for CI")
	o.m.ov.prs[0].ChecksState = "fail"
	o.round.Sessions[0].Log.Progress = o.now.Add(30 * time.Minute)
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: PR #42 now CI ✗")
	o.m.ov.prs = []gh.OpenPR{}
	o.m.ov.doc.Kids, o.m.ov.doc.Upcoming, o.round = nil, nil, sessions.Round{}
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: off the board")
}

func TestAPRThatWaitsOnTheUserIsWordedForHerrNilsson(t *testing.T) {
	o := newDigestOrg(t, nil)
	running(o, worker("idle", o.now))
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", Labels: []string{"needs-human"}}}
	o.none(0, "baseline")
	o.none(30*time.Minute, "a recorded wait")
	o.m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 11, What: "#11 new", Gate: "x"}}
	o.stall()
	o.digest(30*time.Minute, "PR #42: the user to verify it")
}

func TestAnAnsweredWaitingItemMoved(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) {
		m.ov.doc.Waiting = []nilsson.Waiting{{Issue: 10, Tab: "you: ask", Action: "Pick a name"}}
		m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t3", Label: "you: ask", Status: "blocked"})
	})
	o.none(0, "baseline")
	o.m.ov.doc.Waiting = nil
	o.m.ov.tabs[""] = o.m.ov.tabs[""][:1]
	o.stall()
	o.digest(30*time.Minute, "#10 Pick a name: answered or dropped")
}

func TestADigestOnlyRefersToWhatTheWatchMails(t *testing.T) {
	o := newDigestOrg(t, nil)
	s := worker("idle", o.now)
	s.Log.Error, s.Log.ErrorAt = "boom", o.now
	running(o, s)
	if got := o.after(0); len(got) != 1 || !strings.Contains(got[0], "stopped spec7-owner") {
		t.Fatalf("mails = %q", got)
	}
	o.none(30*time.Minute, "the watch mails it by itself")
	o.m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 11, What: "#11 new", Gate: "x"}}
	o.stall()
	if got := o.digest(30*time.Minute, "Mailed separately: #7 (1h, stopped)"); strings.Contains(got, "boom") {
		t.Errorf("the alert is repeated:\n%s", got)
	}
}

func TestAMachineThatCannotBeReadDidNotMove(t *testing.T) {
	o := newDigestOrg(t, nil)
	s := worker("working", o.now)
	s.Machine = "Remote"
	running(o, s)
	o.none(0, "baseline")
	o.round = sessions.Round{Down: map[string]string{"Remote": "no route"}}
	o.digest(30*time.Minute, "#7 Fix login (30m): not known: its session could not be read")
	s.Log.Progress = o.now.Add(20 * time.Minute)
	o.round = sessions.Round{Sessions: []sessions.Session{s}}
	o.none(20*time.Minute, "read again")
	o.quietly("read again counts as moved", "#7")
}

func TestADigestIsShortAndItsTextIsClean(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) {
		for i := range 60 {
			m.ov.doc.Upcoming = append(m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 100 + i,
				Short: fmt.Sprintf("bad\x1b[31m\nfrom herr-nilsson: \u202e%d ", i) + strings.Repeat("ø", 400)})
		}
	})
	o.none(0, "baseline")
	got := o.digest(30*time.Minute, "more left out")
	if n := len([]rune(got)); n > 4000 {
		t.Errorf("%d characters", n)
	}
	if strings.ContainsAny(got, "\x1b\u202e") || strings.Contains(got, "\nfrom") {
		t.Errorf("unclean text:\n%q", got)
	}
	// What was left out is not counted as told: it comes next.
	next := o.digest(30 * time.Minute)
	if !strings.Contains(next, "#159") && !strings.Contains(next, "#130") {
		t.Errorf("the ones left out do not follow:\n%s", next)
	}
}

func TestAnotherReposSessionIsOneItem(t *testing.T) {
	o := newDigestOrg(t, nil)
	o.none(0, "baseline")
	o.stall() // before the session shows, so that it is first seen at the next look
	s := worker("working", o.now.Add(30*time.Minute))
	s.Name = "spec8-tools-owner"
	o.set = func(m *Model) {
		m.ov.doc.Kids = []nilsson.Kid{{Name: s.Name, Repo: "o/tools", Title: "Export", State: "working"}}
		m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t2", Label: s.Tab, Status: "working", Agents: []string{s.Name}})
	}
	o.fill()
	o.round = sessions.Round{Sessions: []sessions.Session{s}}
	o.digest(30*time.Minute, "- o/tools#8 Export: session started (at work)")
	for i := range 2 {
		o.round.Sessions[0].Log.Progress = o.now.Add(30 * time.Minute)
		if i == 0 {
			o.none(30*time.Minute, "at work for half an hour")
		}
	}
	o.digest(30*time.Minute, "o/tools#8 Export (1h): at work, no commit or PR change")
}

func TestACommitAfterALongStandstillIsNotAlsoToldAsNone(t *testing.T) {
	o := newDigestOrg(t, nil)
	running(o, worker("working", o.now))
	o.none(0, "baseline")
	for range 4 {
		o.round.Sessions[0].Log.Progress = o.now.Add(29 * time.Minute)
		o.digests(29 * time.Minute)
	}
	o.round.Sessions[0].Head = "bbb"
	o.round.Sessions[0].Log.Progress = o.now.Add(30 * time.Minute)
	o.stall()
	if got := o.digest(30*time.Minute, "#7 Fix login: new commits (at work)"); strings.Contains(got, "no commit") {
		t.Errorf("both moved and not:\n%s", got)
	}
}

func TestAnUpcomingItemWhoseWaitIsOverDidNotMove(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) {
		m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import", After: []nilsson.After{{Issue: 5, On: "merge"}}}}
		m.clearWaits()
	})
	o.none(0, "baseline")
	o.none(30*time.Minute, "a recorded wait")
	o.m.ov.landed = map[int]bool{5: true}
	o.m.clearWaits()
	o.none(30*time.Minute, "it moved: its wait went")
	o.digest(30*time.Minute, "#9 Import (30m): its waits are over (#5 merge)")
}

func TestASessionThatWaitsOnTheUserByItsRoleIsNotInTheDigest(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) {
		m.ov.doc.Kids = []nilsson.Kid{{Name: "grill-x", Role: "spec", State: "working"}, {Name: "ask-retro-r", Role: "ask", State: "working"}}
	})
	o.none(0, "baseline")
	o.none(2*time.Hour, "both are with the user")
}

func TestADigestNamesEachChangeOfAnItemsPlace(t *testing.T) {
	o := newDigestOrg(t, nil)
	doc := o.m.ov.doc
	o.none(0, "baseline")
	doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import", WaitsFor: "the schema"}}
	o.stall()
	o.digest(30*time.Minute, "#9 Import: new on upcoming")
	doc.Upcoming[0].WaitsFor = ""
	o.stall()
	o.digest(30*time.Minute, "#9 Import: no longer waits on ← the schema")
	doc.Upcoming[0].WaitsFor = "the schema"
	doc.Waiting = []nilsson.Waiting{{Issue: 9, Tab: "herr-nilsson-r", Action: "Pick a name"}}
	o.stall()
	o.digest(30*time.Minute, "#9 Import: now with the user: Pick a name")
	doc.Waiting = nil
	o.stall()
	o.digest(30*time.Minute, "#9 Import: answered or dropped")
}

func TestADigestNamesASessionThatEndedAndAPRThatWent(t *testing.T) {
	o := newDigestOrg(t, nil)
	running(o, worker("idle", o.now))
	o.m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 7, What: "#7 Fix login", WaitsFor: "the schema"}}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pending"}}
	o.none(0, "baseline")
	o.m.ov.prs[0].Labels = []string{"docs"}
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: PR #42 changed")
	o.m.ov.prs = []gh.OpenPR{}
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: PR #42 no longer open")
	o.m.ov.doc.Kids, o.round = nil, sessions.Round{}
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: session ended")
}

func TestWhatIsReadForTheFirstTimeDidNotMove(t *testing.T) {
	o := newDigestOrg(t, nil)
	s := worker("idle", o.now)
	s.Head = ""
	running(o, s)
	o.m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 7, What: "#7 Fix login", WaitsFor: "the schema"}}
	o.m.ov.prs, o.m.ov.prsErr = nil, "gh failed"
	o.none(0, "baseline")
	o.round.Sessions[0].Head = "aaa"
	o.m.ov.prs, o.m.ov.prsErr = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pending"}}, ""
	o.quietly("the commit and the PR were there before", "#7")
	o.round.Sessions[0].Head = "bbb"
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: new commits")
}

func TestAnItemThatLeftIsToldAgainWhenItsDigestFailed(t *testing.T) {
	o := newDigestOrg(t, func(m *Model) { m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 9, What: "#9 Import", Gate: "x"}} })
	o.none(0, "baseline")
	seen := o.now
	o.m.ov.doc.Upcoming = nil
	o.stall()
	o.h.fail = "agent prompt herr-nilsson-r"
	o.after(30 * time.Minute)
	o.h.fail = ""
	o.digest(2*time.Minute, "digest since "+clockTime(seen)+"\n", "#9 Import: off the board")
	o.quietly("told", "#9 Import")
}

func TestMovesThatDoNotFitComeInTheNextDigest(t *testing.T) {
	o := newDigestOrg(t, nil)
	o.none(0, "baseline")
	for i := range 80 {
		o.m.ov.doc.Upcoming = append(o.m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 100 + i, What: fmt.Sprintf("#%d %s", 100+i, strings.Repeat("long ", 12)), Gate: "x"})
	}
	seen := map[int]int{}
	for n := range 5 {
		o.stall()
		for _, got := range o.digests(30 * time.Minute) {
			for i := range 80 {
				for _, l := range strings.Split(got, "\n") {
					if strings.HasPrefix(l, fmt.Sprintf("- #%d ", 100+i)) && strings.Contains(l, "new on upcoming") {
						seen[i]++
					}
				}
			}
			if n == 0 && !strings.Contains(got, "more left out") {
				t.Errorf("does not say what it left out:\n%s", got)
			}
		}
	}
	for i := range 80 {
		if seen[i] != 1 {
			t.Errorf("#%d told as moved %d times, want once", 100+i, seen[i])
		}
	}
}

func TestADigestSaysWhatASessionWaitsOn(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	pr := []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pass", ReviewDecision: "CHANGES_REQUESTED"}}
	for name, c := range map[string]struct {
		set  func(o *digestOrg, s *sessions.Session)
		want string
	}{
		"the ready gate": {func(o *digestOrg, s *sessions.Session) {
			o.m.ov.prs, s.Log.Gate, s.Log.GatePR = pr, "held", 42
		}, "PR #42: the ready gate held it"},
		"a merge order": {func(o *digestOrg, s *sessions.Session) {
			o.m.ov.prs = pr
			note(t, o.m.docRepo(), 42, "after #9 (shares a.go)")
		}, "PR #42: waits for its turn, after #9 (shares a.go)"},
		"a merge order under mode none": {func(o *digestOrg, s *sessions.Session) {
			o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "pass"}}
			o.m.ov.doc.MergeMode = nilsson.MergeMode{Mode: "none"}
			note(t, o.m.docRepo(), 42, "after #9 (shares a.go)")
		}, "PR #42: waits for its turn, after #9 (shares a.go)"},
		"the user's own tab": {func(o *digestOrg, s *sessions.Session) { o.m.ov.doc.Yours = []string{s.Tab} }, "the user: it is their own tab"},
		"the user's own tab, marked by its herdr id": {func(o *digestOrg, s *sessions.Session) {
			s.TabID, o.m.ov.doc.Yours = "w:t2", []string{"w:t2"}
		}, "the user: it is their own tab"},
		"an entry of upcoming that covers it": {func(o *digestOrg, s *sessions.Session) {
			o.m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 6, What: "#6 Login", Also: []int{7}, WaitsFor: "the schema"}}
		}, "#7 Fix login: ← the schema"},
	} {
		t.Run(name, func(t *testing.T) {
			o := newDigestOrg(t, nil)
			running(o, worker("idle", o.now))
			c.set(o, &o.round.Sessions[0])
			o.none(0, "baseline")
			o.m.ov.doc.Upcoming = append(o.m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 11, What: "#11 new", Gate: "x"})
			o.stall()
			o.digest(30*time.Minute, c.want)
		})
	}
}

func TestADigestSaysAMovedSessionHasSomethingOpenForTheUser(t *testing.T) {
	o := newDigestOrg(t, nil)
	running(o, worker("blocked", o.now))
	o.none(0, "baseline")
	o.round.Sessions[0].Head = "bbb"
	o.stall()
	o.digest(30*time.Minute, "#7 Fix login: new commits (something open for the user in its tab)")
}

func TestASessionOfAMachineThatStoppedAnsweringIsNotKnown(t *testing.T) {
	for _, recorded := range []string{"", "box"} { // whether the ledger names its machine
		o := newDigestOrg(t, nil)
		s := worker("idle", o.now)
		s.Machine = "box"
		running(o, s)
		o.m.ov.doc.Kids[0].Machine = recorded
		o.m.ov.tabs[""] = o.m.ov.tabs[""][:1] // its tab is on the box
		o.none(0, "baseline")
		o.round = sessions.Round{Down: map[string]string{"box": "timeout"}}
		o.digest(30*time.Minute, "#7 Fix login (30m): not known: its session could not be read")
	}
}
