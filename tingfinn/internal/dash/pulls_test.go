package dash

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// pullsModel is a train holding #11 and #12 of ten open PRs, one of each stage.
func pullsModel(t *testing.T) (*Model, time.Time) {
	t.Helper()
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	m := New(gh.New(&fakeRunner{empty: true}, "o/r"), "o/r", "", "")
	m.now = func() time.Time { return now }
	m.ov.doc = &nilsson.Doc{Repo: "o/r", MergeMode: nilsson.MergeMode{Mode: "all"}, Owners: map[int]string{}}
	for n := 1; n <= 12; n++ {
		m.ov.doc.Owners[n] = "someone"
	}
	m.ov.train = &nilsson.Train{Running: true, Queue: []nilsson.Car{{PR: 12}, {PR: 11}}}
	dir := t.TempDir()
	p := filepath.Join(dir, "o_r.orders.md")
	if err := os.WriteFile(p, []byte("- hold: infra/** the release\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	holds, err := nilsson.LoadHolds(p)
	if err != nil {
		t.Fatal(err)
	}
	m.ov.holds = holds
	ago := func(h int) time.Time { return now.Add(-time.Duration(h) * time.Hour) }
	m.ov.prsRead, m.ov.merged = true, []time.Time{ago(1), ago(3), ago(20)}
	m.ov.prs = []gh.OpenPR{
		{Number: 1, Title: "feat(x): a draft (#77)", IsDraft: true, Moved: ago(2)},
		{Number: 2, Title: "conflicting", MergeState: "DIRTY", Moved: ago(5)},
		{Number: 3, Title: "red", ChecksState: "fail", Moved: ago(60)},
		{Number: 4, Title: "threads", OpenThreads: 2, Moved: ago(1)},
		{Number: 5, Title: "asked", ReviewDecision: "CHANGES_REQUESTED", Moved: ago(2)},
		{Number: 6, Title: "running", ChecksState: "pending", ChecksDone: 12, ChecksTotal: 18, Moved: now.Add(-9 * time.Minute)},
		{Number: 7, Title: "look", Labels: []string{"needs-human"}, Moved: ago(3)},
		{Number: 8, Title: "unreviewed", ReviewDecision: "REVIEW_REQUIRED", Moved: ago(4)},
		{Number: 9, Title: "waits", Files: []string{"infra/a.tf"}, Moved: ago(6)},
		{Number: 10, Title: "free", Files: []string{"src/a.go"}, Moved: ago(1)},
		{Number: 11, Title: "second", AutoMerge: true, ChecksState: "pending", ChecksDone: 3, ChecksTotal: 4, QueuedAt: ago(1), Moved: ago(9)},
		{Number: 12, Title: "first", AutoMerge: true, ChecksState: "pass", MergeState: "CLEAN", QueuedAt: ago(2)},
	}
	return m, now
}

func pullText(m *Model, w int) string {
	var out []string
	for _, r := range m.pullRows(w, m.prSet(), nil) {
		out = append(out, strings.TrimRight(ansi.Strip(r.lines[0]), " "))
	}
	return strings.Join(out, "\n")
}

// The train's queue leads in its order, the rest follow by how close they are
// to merging; the stage with the most waiting is named and its slowest PR marked.
func TestPullRows(t *testing.T) {
	m, _ := pullsModel(t)
	want := `PULL REQUESTS 12  ● train · all
⇶2  ◐2  ✘1  ⏸1  ✔2 today  ⧗ fix 2d
1 #12 first        merging   GitHub to merge it     2h
2 #11 second       queued    CI 3/4                 1h
  #10 free         ready     to be queued           1h
⏸ #9  waits        held      the release            6h
  #6  running      CI 12/18  checks to finish       9m
  #8  unreviewed   review    a review               4h
  #7  look         review    you to verify it       3h
  #5  asked        review    requested changes      2h
  #4  threads      review    2 open threads         1h
  #3  red          fix       failed CI             ⧗2d
  #2  conflicting  fix       conflicts with main    5h
  #1  a draft      draft     its session to finish  2h`
	if got := pullText(m, 90); got != want {
		t.Errorf("column =\n%s\nwant\n%s", got, want)
	}
}

func TestPullLineOfAQueuedPR(t *testing.T) {
	m, _ := pullsModel(t)
	q := gh.OpenPR{Number: 11, AutoMerge: true}
	with := func(f func(*gh.OpenPR)) gh.OpenPR { p := q; f(&p); return p }
	for _, c := range []struct {
		p     gh.OpenPR
		place int
		want  string
		warn  bool
	}{
		{q, 0, "the train: not in its queue", true},
		{with(func(p *gh.OpenPR) { p.MergeState = "DIRTY" }), 2, "conflicts with main", true},
		{with(func(p *gh.OpenPR) { p.ChecksState = "fail" }), 2, "failed CI", true},
		{with(func(p *gh.OpenPR) { p.MergeState = "BEHIND" }), 2, "an update from main", false},
		{with(func(p *gh.OpenPR) { p.ChecksState = "pending" }), 2, "CI", false},
		{with(func(p *gh.OpenPR) { p.OpenThreads = 1; p.ChecksState = "pass" }), 2, "1 open thread", true},
		{with(func(p *gh.OpenPR) { p.ReviewDecision = "CHANGES_REQUESTED" }), 2, "requested changes", true},
		{with(func(p *gh.OpenPR) { p.ReviewDecision = "REVIEW_REQUIRED" }), 2, "a review", true},
		{with(func(p *gh.OpenPR) { p.VerifyIssue = "#7" }), 2, "you to verify issue #7", true},
		{with(func(p *gh.OpenPR) { p.VerifyIssue = "o/spec#7" }), 2, "you to verify issue o/spec#7", true},
		{with(func(p *gh.OpenPR) { p.MergeState = "BLOCKED" }), 2, "checks to start", false},
		{with(func(p *gh.OpenPR) { p.MergeState, p.ChecksState = "BLOCKED", "pass" }), 2, "GitHub: it blocks the merge", true},
		{with(func(p *gh.OpenPR) { p.MergeState, p.ChecksState = "UNKNOWN", "pass" }), 2, "GitHub to say if it can merge", false},
	} {
		if l := m.pullLine(c.p, c.place); l.stage != stQueued || l.waits != c.want || l.warn != c.warn {
			t.Errorf("%+v at %d = %+v, want %q", c.p, c.place, l, c.want)
		}
	}
	// GitHub merges what it calls mergeable, whatever its issue or threads say.
	for state, want := range map[string]string{"CLEAN": "GitHub to merge it", "HAS_HOOKS": "GitHub to merge it, unverified: issue #7"} {
		p := gh.OpenPR{Number: 11, AutoMerge: true, MergeState: state, OpenThreads: 1}
		if state == "HAS_HOOKS" {
			p.VerifyIssue = "#7"
		}
		if l := m.pullLine(p, 2); l.stage != stMerging || l.waits != want {
			t.Errorf("%s = %+v, want %q", state, l, want)
		}
	}
	if l := m.pullLine(gh.OpenPR{Number: 11, AutoMerge: true, MergeState: "CLEAN", VerifyIssue: "o/spec#7"}, 2); l.waits != "GitHub to merge it, unverified: issue o/spec#7" {
		t.Errorf("merging past an issue elsewhere: %+v", l)
	}
	if l := m.pullLine(gh.OpenPR{Number: 11, AutoMerge: true, MergeState: "CLEAN", Labels: []string{"needs-human"}}, 2); l.stage != stQueued || l.waits != "you to verify it" {
		t.Errorf("labelled needs-human: %+v", l)
	}
	m.ov.train.Running = false
	if l := m.pullLine(q, 2); l.waits != "the train: it is not running" || !l.warn {
		t.Errorf("stopped train: %+v", l)
	}
	// Taken off a stopped train, it leaves the queue the train left behind.
	m.ov.prs[10].AutoMerge = false
	if ls := m.pullLines(); ls[0].p.Number != 12 || ls[1].p.Number == 11 || m.prSet().queued[11] {
		t.Errorf("a dequeued PR is still queued: %+v", ls[1])
	}
	m.ov.prs[10].AutoMerge, m.ov.train.Running = true, true
	m.ov.trainErr = "bad json"
	if l := m.pullLine(q, 2); l.waits != "the train: its state cannot be read" {
		t.Errorf("unreadable train: %+v", l)
	}
	m.ov.trainErr = ""
	// Auto-merge on but unknown to the train sorts after the train's queue.
	m.ov.prs = append([]gh.OpenPR{{Number: 20, AutoMerge: true}}, m.ov.prs...)
	if ls := m.pullLines(); ls[0].p.Number != 12 || ls[2].p.Number != 20 {
		t.Errorf("order = #%d, #%d, #%d", ls[0].p.Number, ls[1].p.Number, ls[2].p.Number)
	}

}

func TestPullLineReasons(t *testing.T) {
	m, now := pullsModel(t)
	if l := m.pullLine(gh.OpenPR{Number: 1, IsDraft: true, ChecksState: "fail"}, 0); l.waits != "its session: CI failed" {
		t.Errorf("red draft: %+v", l)
	}
	// More files than were read: it may be held, and says so.
	if l := m.pullLine(gh.OpenPR{Number: 1, MoreFiles: true, Files: []string{"src/a"}}, 0); l.stage != stHeld || !strings.HasPrefix(l.waits, "maybe") {
		t.Errorf("a very large PR: %+v", l)
	}
	m.ov.holds = []nilsson.Hold{{}}
	if l := m.pullLine(gh.OpenPR{Number: 1}, 0); l.waits != "a hold in the standing orders" {
		t.Errorf("a hold with no reason: %+v", l)
	}
	m.ov.holds = nil
	// The train's reason for a pull stands until the PR moves again.
	m.ov.train.LastPulled = &nilsson.Event{PR: 1, At: now.Add(-time.Hour), Reason: "CI failed twice"}
	if l := m.pullLine(gh.OpenPR{Number: 1, Moved: now.Add(-2 * time.Hour)}, 0); l.waits != "pulled: CI failed twice" || !l.warn {
		t.Errorf("pulled: %+v", l)
	}
	if l := m.pullLine(gh.OpenPR{Number: 1, Moved: now}, 0); l.waits != "to be queued" {
		t.Errorf("pulled, then pushed to: %+v", l)
	}
	if l := m.pullLine(gh.OpenPR{Number: 1, MergeState: "DIRTY"}, 0); l.stage != stFix || l.waits != "pulled: CI failed twice" {
		t.Errorf("pulled with conflicts: %+v", l)
	}
	m.ov.train.LastPulled = nil
	for mode, want := range map[string]string{"none": "your yes: merge mode none", "": "your yes: merge mode none", "safe-only": "the ready gate: safe-only"} {
		m.ov.doc.MergeMode.Mode = mode
		if l := m.pullLine(gh.OpenPR{Number: 1}, 0); l.waits != want {
			t.Errorf("merge mode %q: %+v", mode, l)
		}
	}
	if l := m.pullLine(gh.OpenPR{Number: 1, VerifyIssue: "#7"}, 0); l.stage != stReview || l.waits != "you to verify issue #7" {
		t.Errorf("needs-human on its issue: %+v", l)
	}
}

// A held PR says why whatever else it waits for, and a session that works on a
// PR by its branch owns it.
func TestPullRowsHeldAndOwned(t *testing.T) {
	m := activityModel(t)
	m.ov.prsRead, m.ov.holds = true, []nilsson.Hold{{Reason: "the release"}}
	rows := m.pullRows(130, m.prSet(), m.activity(m.ov.doc, m.prSet()))
	line := func(n string) string {
		for _, r := range rows {
			if s := ansi.Strip(strings.Join(r.lines, "")); strings.Contains(s, n) {
				return s
			}
		}
		return ""
	}
	for n, want := range map[string]string{
		"#3210": "its session to finish · ⏸ the release",
		"#3205": "failed CI · ⏸ the release",
		"#3301": "needs an owner · ⏸ the release",
	} {
		if got := line(n); !strings.Contains(got, want) || strings.HasPrefix(got, "!") != (n == "#3301") {
			t.Errorf("%s = %q, want %q", n, got, want)
		}
	}
}

// A session owns the PR of its branch or issue also when its tab cannot be
// read, on the screen and in the snapshot alike.
func TestPROwnerWithoutItsTab(t *testing.T) {
	m := activityModel(t)
	m.ov.prsRead, m.ov.tabs = true, nil
	ps := m.prSet()
	for n, want := range map[int]string{3210: "spec3174-owner", 3205: "spec3117-owner", 3301: "", 3300: "merge train", 3090: "verification"} {
		p, _ := ps.open(n)
		if got := m.prOwner(p, ps); got != want {
			t.Errorf("#%d's owner = %q, want %q", n, got, want)
		}
	}
	if got := m.prOwner(gh.OpenPR{Number: 1, VerifyIssue: "#7"}, ps); got != "verification" {
		t.Errorf("needs-human on its issue: owner %q", got)
	}
	m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "stray", Issue: 2967})
	p, _ := ps.open(3052)
	if got := m.prOwner(p, ps); got != "stray" {
		t.Errorf("the PR of a session's issue: owner %q", got)
	}
	if got := strings.Join(section(m.ovRows(130, true), "Open PRs"), "\n"); !strings.Contains(got, "owner spec3174-owner") {
		t.Errorf("the snapshot disagrees:\n%s", got)
	}
}

// What is wrong and why it is held both show on a narrow column.
func TestPullHoldNarrow(t *testing.T) {
	m, _ := pullsModel(t)
	m.ov.prs = []gh.OpenPR{{Number: 1, Title: strings.Repeat("long ", 30), MergeState: "DIRTY"}}
	m.ov.holds = []nilsson.Hold{{Reason: "Freeze " + strings.Repeat("why ", 30)}}
	for _, w := range []int{56, 80, 120} {
		if got := pullText(m, w); !strings.Contains(got, "conflict") || !strings.Contains(got, "⏸ Fre") {
			t.Errorf("w=%d:\n%s", w, got)
		}
	}
}

// A title keeps what is left when it is only a type or only its tickets.
func TestPullTitles(t *testing.T) {
	m, _ := pullsModel(t)
	m.ov.prs = []gh.OpenPR{{Number: 1, Title: "(#77)"}, {Number: 2, Title: "Fix the login: again"}, {Number: 3, Title: "fix(auth): the login (#5)"}}
	got := pullText(m, 90)
	for _, want := range []string{"#1 (#77) ", "#2 Fix the login: again ", "#3 the login  "} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q:\n%s", want, got)
		}
	}
}

// What cannot be read is said, never shown as nothing open.
func TestPullRowsStates(t *testing.T) {
	m, _ := pullsModel(t)
	m.ov.prs, m.ov.holdsErr, m.ov.trainErr = nil, "orders: denied", "bad json"
	if got := pullText(m, 90); !strings.Contains(got, "no open PRs") || !strings.Contains(got, "holds: orders: denied") || !strings.Contains(got, "✘ train: bad json") {
		t.Errorf("errors:\n%s", got)
	}
	m.ov.prsRead = false
	if got := pullText(m, 90); !strings.Contains(got, "loading…") || strings.Contains(got, "today") {
		t.Errorf("not read yet:\n%s", got)
	}
}

// Every width keeps a PR on one line inside it.
func TestPullRowsWidth(t *testing.T) {
	m, _ := pullsModel(t)
	m.ov.prs[8].Title = strings.Repeat("long ", 40)
	m.ov.prs[8].Files, m.ov.holds = nil, []nilsson.Hold{{Reason: strings.Repeat("why ", 40)}}
	for _, w := range []int{20, 40, 56, 90, 200} {
		for _, r := range m.pullRows(w, m.prSet(), nil) {
			if len(r.lines) != 1 || ansi.StringWidth(r.lines[0]) > w {
				t.Errorf("w=%d: %q", w, r.lines)
			}
		}
	}
}

// Enter on a PR goes to the tab of the session that owns it.
func TestPullTab(t *testing.T) {
	m := activityModel(t)
	act := m.activity(m.ov.doc, m.prSet())
	for n, want := range map[int]string{3210: "w:t3", 3205: "w:t4", 3092: "w:t1", 3301: ""} {
		got := ""
		if tab, _ := m.pullTab(gh.OpenPR{Number: n}, m.prSet(), act); tab != nil {
			got = tab.ID
		}
		if got != want {
			t.Errorf("#%d's tab = %q, want %q", n, got, want)
		}
	}
	if tab, machine := m.pullTab(gh.OpenPR{Number: 3090}, m.prSet(), act); tab == nil || tab.ID != "r:t1" || machine != "Remote" {
		t.Errorf("#3090's tab = %+v on %q, want the remote one", tab, machine)
	}
	// Else a waiting item about the PR leads to its tab.
	m.ov.doc.Waiting = []nilsson.Waiting{{Action: "Look", PR: 3301, Tab: "grill wizard-sessions"}}
	if tab, _ := m.pullTab(gh.OpenPR{Number: 3301}, m.prSet(), act); tab == nil || tab.ID != "w:t5" {
		t.Errorf("#3301's tab = %+v, want the waiting item's", tab)
	}
	m.ov.doc = nil
	if tab, _ := m.pullTab(gh.OpenPR{Number: 3301}, m.prSet(), nil); tab != nil {
		t.Errorf("a tab without the board files: %+v", tab)
	}
}

// The highlight covers the PR, not the card left of it, and the board opens
// below the column, at what waits on the user.
func TestPullSelection(t *testing.T) {
	m, _, _ := overviewTest(t)
	withSlots(t, m, &fakeSlots{status: statusJSON, order: `{}`})
	m.Update(tea.WindowSizeMsg{Width: 120, Height: 60})
	if r := m.rows[m.cur]; strings.HasPrefix(r.key, pullKey) {
		t.Errorf("the board opens on %q", r.key)
	}
	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	m.ovRebuild()
	selectRow(t, m, "Add feature")
	from := m.rows[m.cur].from
	if ref := rowRef(m.rows[m.cur]); !strings.HasPrefix(ref, "PR #42 (1 #42 Add feature") {
		t.Errorf("a message about the PR names it %q", ref)
	}
	right := ansi.TruncateLeft(ansi.Strip(m.rows[m.cur].lines[0]), from, "")
	if from == 0 || !strings.Contains(m.View(), selFocus.Render(right)) {
		t.Errorf("the selected PR is not highlighted from column %d:\n%s", from, m.View())
	}
}

// A changed standing orders file is read on the next tick, and an unreadable
// one is said.
func TestHoldsAreReadFromTheOrders(t *testing.T) {
	m, _, _ := overviewTest(t)
	p := nilsson.OrdersPath(m.ov.decisions)
	if p == "" {
		t.Fatalf("no orders path beside %q", m.ov.decisions)
	}
	if err := os.WriteFile(p, []byte("- hold: until noon\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(false)
	m.ov.doc.Owners = map[int]string{44: "someone"}
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "⏸3") || !strings.Contains(s, "held") || !strings.Contains(s, "until noon") {
		t.Errorf("hold not shown:\n%s", s)
	}
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(p, 0o755); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(false)
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "holds: ") {
		t.Errorf("unreadable orders not said:\n%s", s)
	}
}

// A session whose entry holds one PR also owns the others for its issue, but
// not a PR that only mentions the issue in its title.
func TestPROwnerOfStackedPRs(t *testing.T) {
	m := &Model{}
	m.ov.doc = &nilsson.Doc{
		Kids: []nilsson.Kid{{Name: "spec2969-owner", Issue: 2969, Branch: "spec/2969-roles", PR: 3284}, {Name: "no-issue", PR: 1},
			{Name: "spec3000-owner", Issue: 3000}, {Name: "by-branch", Branch: "sweep/names", PR: 2},
			{Name: "old", Issue: 4000, State: "gone"}, {Name: "new", Issue: 4000, State: "working"}, {Name: "early", Issue: 5000}, {Name: "six", Issue: 6000}},
		Owners: map[int]string{3350: "spec7-owner"},
	}
	m.ov.prs = []gh.OpenPR{
		{Number: 3284, HeadRefName: "spec/2969-roles"},
		{Number: 3343, HeadRefName: "feat/2969-end-old-login", IsDraft: true},
		{Number: 3344, HeadRefName: "feat/2969-drop-backend-1", IsDraft: true},
		{Number: 3345, HeadRefName: "other", Closes: []int{2969}},
		{Number: 3350, HeadRefName: "feat/2969-taken-over"},
		{Number: 3351, HeadRefName: "docs/notes", Title: "Notes after #2969"},
		{Number: 3352, HeadRefName: "feat/2969-last", Title: "The last, before #3000"},
		{Number: 3353, HeadRefName: "sweep/names", Closes: []int{2969}},
		{Number: 3354, HeadRefName: "fix/0-day"},
		{Number: 3355, HeadRefName: "feat/4000-x"},
		{Number: 3356, HeadRefName: "a", Title: "Before #5000"},
		{Number: 3357, HeadRefName: "b", Title: "Mentions #6000"},
		{Number: 3358, HeadRefName: "feat/6000-x"},
	}
	ps := m.prSet()
	for i, want := range []string{"spec2969-owner", "spec2969-owner", "spec2969-owner", "spec2969-owner", "spec7-owner", "", "spec2969-owner", "by-branch", "", "new", "early", "", "six"} {
		if got := m.prSession(m.ov.prs[i], ps); got != want {
			t.Errorf("#%d: owner %q, want %q", m.ov.prs[i].Number, got, want)
		}
	}
}

// x tells the session the board names as owner, unless it is finished.
func TestOwnerTellerOfStackedPR(t *testing.T) {
	m := &Model{repo: "o/r"}
	m.ov.prs = []gh.OpenPR{{Number: 3343, HeadRefName: "feat/2969-end-old-login"}}
	for state, want := range map[string]string{"working": "spec2969-owner", "done": m.nilssonAgent(), "gone": m.nilssonAgent()} {
		m.ov.doc = &nilsson.Doc{Owners: map[int]string{3343: "herr-nilsson"}, Kids: []nilsson.Kid{{Name: "spec2969-owner", Issue: 2969, PR: 3284, State: state}}}
		if got, _ := m.ownerTeller(3343); got != want {
			t.Errorf("%s: tells %q, want %q", state, got, want)
		}
		m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{})
		if got, _ := m.ownerTeller(1); got != m.nilssonAgent() {
			t.Errorf("a PR that is not open: tells %q", got)
		}
	}
}
