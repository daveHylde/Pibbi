package dash

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// watchModel is activityModel watching, with a fake herdr and gh, a kid idle
// with no PR and no Waiting row in tab 6, and a clock the test moves.
func watchModel(t *testing.T) (*Model, *fakeRunner, *fakeHerdr, *time.Time) {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	m := activityModel(t)
	f := &fakeRunner{empty: true, canned: map[string]string{}}
	h := &fakeHerdr{}
	m.c, m.herdr, m.Watch = gh.New(f, "o/r"), nilsson.Herdr{Run: h.run}, true
	m.ov.herdrErr = map[string]string{}
	m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "spec3200-owner", Tab: "#3200 Idle one", Issue: 3200, State: "working"})
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t6", Pos: 6, Label: "#3200 Idle one", Status: "idle", Agents: []string{"spec3200-owner"}})
	now := time.Now()
	m.now = func() time.Time { return now }
	return m, f, h, &now
}

// mails is what tingfinn sent herr-nilsson-r (no inbox claimed: herdr agent prompt).
func mails(h *fakeHerdr) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	for _, c := range h.calls {
		if s, ok := strings.CutPrefix(c, "agent prompt herr-nilsson-r "); ok {
			out = append(out, s)
		}
	}
	return out
}

func actFor(m *Model, label string) actLine {
	for _, l := range m.activity(m.ov.doc, m.prSet()) {
		if l.r.tab != nil && l.r.tab.Label == label {
			return l
		}
	}
	return actLine{}
}

func TestWatchBoardMarksEveryTabWithItsOwner(t *testing.T) {
	m, _, _, _ := watchModel(t)
	// A tab with no session, no Waiting row and not the user's is red on the board.
	l := actFor(m, "grill wizard-sessions")
	if l.own != ownNone || l.g.mark != "!" || l.g.st.GetForeground() != errSt.GetForeground() || !strings.Contains(l.snap, "unaccounted: no owner") {
		t.Errorf("unowned tab = %+v", l)
	}
	if l := actFor(m, "spec #2481 drafts PR #3090"); l.own != ownNone {
		t.Errorf("unowned remote tab own = %v", l.own)
	}
	if l := actFor(m, "#3200 Idle one"); l.own != ownIdle || !strings.Contains(l.snap, "idle, not in Waiting on you") {
		t.Errorf("idle kid = %+v", l)
	}
	if l := actFor(m, "spec3068-owner"); l.own != ownDone {
		t.Errorf("done kid's tab own = %v", l.own)
	}
	// Working, idle on an open PR, named by a Waiting row, or marked the user's own: owned.
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "#3200 Idle one", What: "approve"}}
	m.ov.doc.Yours = []string{"Grill Wizard-Sessions"}
	for _, lb := range []string{"#3174 Gitea apply", "spec3117-owner", "#3200 Idle one", "grill wizard-sessions"} {
		if l := actFor(m, lb); l.own != ownOK || strings.Contains(l.snap, "unaccounted") {
			t.Errorf("%s own = %v, snap %q", lb, l.own, l.snap)
		}
	}
	// A wizard tab, a blocked session and a kid whose agent is gone.
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t7", Pos: 7, Label: "you: stripe keys"},
		nilsson.Tab{ID: "w:t8", Pos: 8, Label: "stray", Status: "blocked", Agents: []string{"stray"}},
		nilsson.Tab{ID: "w:t9", Pos: 9, Label: "grill-search"})
	// Waiting on the user but in no Waiting row: herr-nilsson must put it there.
	for _, lb := range []string{"you: stripe keys", "stray"} {
		if l := actFor(m, lb); l.own != ownWait || !strings.Contains(l.snap, "waits on you, not in Waiting on you") {
			t.Errorf("%s own = %v, snap %q", lb, l.own, l.snap)
		}
	}
	m.ov.doc.Waiting = append(m.ov.doc.Waiting, nilsson.Waiting{Tab: "you: stripe keys"}, nilsson.Waiting{Tab: "stray"})
	for _, lb := range []string{"you: stripe keys", "stray"} {
		if l := actFor(m, lb); l.own != ownOK {
			t.Errorf("%s with its Waiting row own = %v", lb, l.own)
		}
	}
	if l := actFor(m, "grill-search"); l.own != ownGone || !strings.Contains(l.snap, "agent gone") {
		t.Errorf("kid's tab without its agent = %+v", l)
	}
}

func TestWatchMailsEachTransitionOnceAfterItsGrace(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.doc.Plan = nil // no stall here
	drive(t, m, m.watchCmd())
	if got := mails(h); len(got) != 0 {
		t.Fatalf("mailed before the grace: %q", got)
	}
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	want := []string{
		`from tingfinn: unaccounted tab "grill wizard-sessions": agent grill-ws`,
		`from tingfinn: finished spec3068-owner in tab "spec3068-owner": done, its tab still open`,
		`from tingfinn: unaccounted tab "spec #2481 drafts PR #3090" on Remote: no agent`,
	}
	if got := mails(h); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("after 3 min = %q, want %q", got, want)
	}
	*now = now.Add(8 * time.Minute)
	drive(t, m, m.watchCmd())
	got := mails(h)
	if len(got) != 4 || got[3] != `from tingfinn: idle spec3200-owner in tab "#3200 Idle one": no open PR, not in Waiting on you` {
		t.Fatalf("after 11 min = %q", got)
	}
	drive(t, m, m.watchCmd())
	if len(mails(h)) != 4 {
		t.Fatalf("mailed a transition twice: %q", mails(h))
	}
	// A tab that leaves the state and comes back is a new transition.
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "grill wizard-sessions", What: "grill"}}
	drive(t, m, m.watchCmd())
	m.ov.doc.Waiting = nil
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if got := mails(h); len(got) != 5 || got[4] != want[0] {
		t.Fatalf("re-entry = %q", got)
	}
}

func TestWatchClosesTheTabOfADoneSessionWhosePRMerged(t *testing.T) {
	m, f, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.doc.Kids[2].PR = 3999 // spec3068-owner, done
	f.canned["pr view 3999 --json state --jq .state"] = "MERGED\n"
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if !h.has("tab close w:t2") {
		t.Fatalf("tab not closed: %v", h.calls)
	}
	for _, s := range mails(h) {
		if strings.Contains(s, "spec3068-owner") {
			t.Errorf("mailed a routine close: %q", s)
		}
	}
	if !strings.Contains(m.status, `closed tab "spec3068-owner": spec3068-owner done, PR #3999 merged`) {
		t.Errorf("status = %q", m.status)
	}
	if f.called("pr view 3999") != 1 {
		t.Errorf("looked the PR up %d times", f.called("pr view 3999"))
	}
}

func TestWatchMailsADoneTabItCannotClose(t *testing.T) {
	m, f, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.doc.Kids[2].PR = 3999
	f.canned["pr view 3999 --json state --jq .state"] = "MERGED\n"
	h.fail = "tab close"
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	want := `from tingfinn: finished spec3068-owner in tab "spec3068-owner": done, PR #3999 merged; could not close the tab: herdr failed`
	if got := mails(h); !strings.Contains(strings.Join(got, "\n"), want) {
		t.Errorf("mails = %q, want %q", got, want)
	}
	// A done session whose PR did not merge keeps its tab, and herr-nilsson hears of it.
	m2, f2, h2, now2 := watchModel(t)
	m2.ov.doc.Plan = nil
	m2.ov.doc.Kids[2].PR = 3998
	f2.canned["pr view 3998 --json state --jq .state"] = "CLOSED\n"
	drive(t, m2, m2.watchCmd())
	*now2 = now2.Add(3 * time.Minute)
	drive(t, m2, m2.watchCmd())
	if h2.has("tab close") || !strings.Contains(strings.Join(mails(h2), "\n"), `finished spec3068-owner in tab "spec3068-owner": done, its tab still open`) {
		t.Errorf("closed PR: calls %v", h2.calls)
	}
}

type errRunner struct{}

func (errRunner) Run(context.Context, ...string) ([]byte, error) { return nil, errors.New("gh down") }

func TestWatchTellsTheOpenTabWhenThePRCannotBeRead(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.doc.Kids[2].PR = 3999
	m.c = gh.New(errRunner{}, "o/r")
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if h.has("tab close") || !strings.Contains(strings.Join(mails(h), "\n"), `finished spec3068-owner in tab "spec3068-owner": done, its tab still open`) {
		t.Errorf("unreadable PR: calls %v", h.calls)
	}
}

func TestWatchRetriesAMailItCouldNotSend(t *testing.T) {
	m, _, h, now := watchModel(t)
	h.fail = "agent prompt"
	m.ov.tabs[""][2].Status = "idle" // #3174, the one working session: a stall too
	drive(t, m, m.watchCmd())
	*now = now.Add(11 * time.Minute)
	drive(t, m, m.watchCmd())
	if !m.statusErr || !strings.Contains(m.status, "herdr failed") {
		t.Errorf("status = %q (err %v)", m.status, m.statusErr)
	}
	h.fail = ""
	drive(t, m, m.watchCmd())
	got := strings.Join(mails(h), "\n")
	for _, w := range []string{`unaccounted tab "grill wizard-sessions"`, "incident: stalled"} {
		if !strings.Contains(got, w) {
			t.Errorf("a failed %q was not sent again: %q", w, got)
		}
	}
}

func TestWatchTellsNoIdleWhileThePRsCannotBeRead(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.prs, m.ov.prsErr = nil, "gh down"
	drive(t, m, m.watchCmd())
	*now = now.Add(11 * time.Minute)
	drive(t, m, m.watchCmd())
	if strings.Contains(strings.Join(mails(h), "\n"), "idle spec3200-owner") {
		t.Errorf("told idle with no PR list: %q", mails(h))
	}
}

func TestWatchTellsAGoneAgentAsGone(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t9", Pos: 9, Label: "grill-search"})
	drive(t, m, m.watchCmd())
	*now = now.Add(11 * time.Minute)
	drive(t, m, m.watchCmd())
	if !strings.Contains(strings.Join(mails(h), "\n"), `from tingfinn: agent gone from tab "grill-search": its session is not in Waiting on you`) {
		t.Errorf("mails = %q", mails(h))
	}
}

func TestWatchTellsATabThatWaitsOnTheUserOutsideWaiting(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t8", Pos: 8, Label: "stray", Status: "blocked", Agents: []string{"stray"}})
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if !strings.Contains(strings.Join(mails(h), "\n"), `from tingfinn: tab "stray" waits on the user (agent stray), not in Waiting on you`) {
		t.Errorf("mails = %q", mails(h))
	}
}

func TestWatchLooksAgainAtAnOpenPRAndClosesTheTabOnceItMerged(t *testing.T) {
	m, f, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.doc.Kids[2].PR = 3999
	f.canned["pr view 3999 --json state --jq .state"] = "OPEN\n"
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if h.has("tab close w:t2") {
		t.Fatal("closed with the PR open")
	}
	f.canned["pr view 3999 --json state --jq .state"] = "MERGED\n"
	drive(t, m, m.watchCmd()) // looked up a minute ago: not yet again
	if f.called("pr view 3999") != 1 {
		t.Fatalf("looked up %d times within the grace", f.called("pr view 3999"))
	}
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if !h.has("tab close w:t2") {
		t.Fatalf("tab not closed once merged: %v", h.calls)
	}
	// The next rounds, before herdr drops the tab, close it no second time.
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if n := strings.Count(strings.Join(h.calls, "\n"), "tab close w:t2"); n != 1 {
		t.Errorf("closed %d times", n)
	}
	// Once the tab is gone, its PR's state is forgotten.
	m.ov.tabs[""] = slices.DeleteFunc(m.ov.tabs[""], func(t nilsson.Tab) bool { return t.ID == "w:t2" })
	drive(t, m, m.watchCmd())
	if _, ok := m.watch.prs[3999]; ok {
		t.Error("kept a closed tab's PR state")
	}
}

func TestWatchLooksNoMoreAtAClosedPR(t *testing.T) {
	m, f, _, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.doc.Kids[2].PR = 3999
	f.canned["pr view 3999 --json state --jq .state"] = "CLOSED\n"
	drive(t, m, m.watchCmd())
	for range 3 {
		*now = now.Add(3 * time.Minute)
		drive(t, m, m.watchCmd())
	}
	if n := f.called("pr view 3999"); n != 1 {
		t.Errorf("looked up a closed PR %d times", n)
	}
}

func TestNoSessionIsIdleBeforeThePRsWereRead(t *testing.T) {
	m, _, _, _ := watchModel(t)
	m.ov.prs, m.ov.prsErr = nil, ""
	if l := actFor(m, "#3200 Idle one"); l.own != ownOK {
		t.Errorf("idle before the PRs loaded: own = %v", l.own)
	}
	m.ov.prsRead = true // read, none open
	if l := actFor(m, "#3200 Idle one"); l.own != ownIdle {
		t.Errorf("idle with no open PR: own = %v", l.own)
	}
}

func TestWatchClosesARemoteDoneTabAndOneWithoutAKidPR(t *testing.T) {
	m, f, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "spec2481-owner", Machine: "Remote", Tab: "spec #2481 drafts PR #3090", State: "done"})
	m.ov.doc.Kids[2].Branch = "spec/3068-sops" // spec3068-owner: no pr, its branch's PR
	m.ov.prs = append(m.ov.prs, gh.OpenPR{Number: 3998, HeadRefName: "spec/3068-sops", Title: "Sops"})
	f.canned["pr view 3998 --json state --jq .state"] = "MERGED\n"
	f.canned["pr view 3090 --json state --jq .state"] = "MERGED\n"
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if !h.has("tab close w:t2") || !h.has("--machine Remote tab close r:t1") {
		t.Fatalf("calls %v", h.calls)
	}
}

func TestOnlyASessionWorkingHoldsOffTheStall(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.tabs[""][2].Status = "idle" // #3174, the one working session
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t8", Pos: 8, Label: "notes", Status: "working", Agents: []string{"mine"}})
	m.ov.doc.Yours = []string{"notes"}
	drive(t, m, m.watchCmd())
	*now = now.Add(11 * time.Minute)
	drive(t, m, m.watchCmd())
	if !strings.Contains(strings.Join(mails(h), "\n"), "incident: stalled") {
		t.Errorf("the user's own working tab held off the stall: %q", mails(h))
	}
}

func TestWatchRaisesAStallIncidentOncePerStall(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.tabs[""][2].Status = "idle" // #3174, the one working session
	incidents := func() int {
		n := 0
		for _, s := range mails(h) {
			if s == "from tingfinn: incident: stalled: 3 plan items, no session working for 10 min" {
				n++
			}
		}
		return n
	}
	drive(t, m, m.watchCmd())
	*now = now.Add(9 * time.Minute)
	drive(t, m, m.watchCmd())
	if incidents() != 0 {
		t.Fatal("stalled before 10 min")
	}
	*now = now.Add(time.Minute)
	drive(t, m, m.watchCmd())
	*now = now.Add(time.Minute)
	drive(t, m, m.watchCmd())
	if incidents() != 1 {
		t.Fatalf("incidents = %d, mails %q", incidents(), mails(h))
	}
	// Work resumes, then stops again: a new stall.
	m.ov.tabs[""][2].Status = "working"
	drive(t, m, m.watchCmd())
	m.ov.tabs[""][2].Status = "idle"
	*now = now.Add(10 * time.Minute)
	drive(t, m, m.watchCmd())
	if incidents() != 2 {
		t.Fatalf("incidents after a second stall = %d", incidents())
	}
	// An empty plan is no stall.
	m.ov.doc.Plan = nil
	*now = now.Add(30 * time.Minute)
	drive(t, m, m.watchCmd())
	if incidents() != 2 {
		t.Fatal("stalled with nothing on plan")
	}
}

func TestWatchOnlyOnTheWatchingBoardWithHerdrRead(t *testing.T) {
	m, _, _, _ := watchModel(t)
	m.ov.herdrErr[""] = "herdr down"
	if m.watchCmd() != nil {
		t.Error("watched without herdr's tabs")
	}
	m.ov.herdrErr[""] = ""
	m.Watch = false
	if m.watchCmd() != nil {
		t.Error("watched on a board that does not watch")
	}
}

func TestTheTimerTickRunsTheWatch(t *testing.T) {
	m, _, h, now := watchModel(t)
	drive(t, m, m.watchCmd())
	*now = now.Add(11 * time.Minute)
	drive(t, m, m.ovOnTick())
	if len(mails(h)) == 0 {
		t.Errorf("tick sent no watch mail: calls %v", h.calls)
	}
}

func TestWatchFlagsAWizardWithNoSessionInCharge(t *testing.T) {
	m, _, h, now := watchModel(t)
	// the default root, as extensions/wizard/plan.ts has it
	home := t.TempDir()
	t.Setenv("PIBBI_WIZARD_STATE", "")
	t.Setenv("HOME", home)
	root := filepath.Join(home, ".local", "state", "pibbi", "wizards")
	for slug, caller := range map[string]string{"owned": "Spec3200-owner\n", "orphan": "spec1-owner\n"} {
		if err := os.MkdirAll(filepath.Join(root, slug), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, slug, "caller"), []byte(caller), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m.ov.tabs[""] = nil
	m.ov.doc.Kids, m.ov.doc.Plan = nil, nil
	m.ov.doc.Waiting = nil
	for i, lb := range []string{"wizard:owned", "wizard:orphan", "wizard: script", "wizard:mine"} {
		m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:" + lb, Pos: i + 1, Label: lb})
		m.ov.doc.Waiting = append(m.ov.doc.Waiting, nilsson.Waiting{Tab: lb, What: "steps"})
	}
	m.ov.doc.Yours = []string{"wizard:mine"}
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:o", Pos: 9, Label: "work", Agents: []string{"spec3200-owner"}})
	m.ov.tabs["Remote"] = []nilsson.Tab{{ID: "r:1", Machine: "Remote", Label: "wizard:elsewhere"}} // its state is not on this machine
	// A Waiting row does not make up for the missing session; the user's own tab needs none.
	for lb, want := range map[string]tabOwn{"wizard:owned": ownOK, "wizard:orphan": ownNoCharge, "wizard: script": ownNoCharge, "wizard:mine": ownOK, "wizard:elsewhere": ownWait} {
		if l := actFor(m, lb); l.own != want {
			t.Errorf("%s own = %v, want %v (%s)", lb, l.own, want, l.snap)
		}
	}
	// Nor is it offered to the user before it has one.
	// A board that does not watch mails nobody, so it shows it.
	for watch, want := range map[bool]string{true: "wizard:owned,wizard:mine,wizard:elsewhere", false: "wizard:owned,wizard:orphan,wizard: script,wizard:mine,wizard:elsewhere"} {
		m.Watch = watch
		var offered []string
		for _, w := range m.liveWaiting(nil) {
			offered = append(offered, w.tab.Label)
		}
		if got := strings.Join(offered, ","); got != want {
			t.Errorf("watch %v: offered = %s", watch, got)
		}
	}
	m.Watch = true
	drive(t, m, m.watchCmd())
	*now = now.Add(3 * time.Minute)
	drive(t, m, m.watchCmd())
	if got := strings.Join(mails(h), "\n"); !strings.Contains(got, `from tingfinn: wizard tab "wizard:orphan" has no session in charge (no agent)`) || strings.Contains(got, "wizard:owned") {
		t.Fatalf("mails = %q", got)
	}
}
