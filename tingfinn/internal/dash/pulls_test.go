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
	m.ov.train = &nilsson.Train{Running: true, Next: 12, Queue: []nilsson.Car{{PR: 12}, {PR: 11}}}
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
		{Number: 12, Title: "first", AutoMerge: true, ChecksState: "pass", QueuedAt: ago(2)},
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
		{q, 2, "its turn", false},
	} {
		if l := m.pullLine(c.p, c.place); l.stage != stQueued || l.waits != c.want || l.warn != c.warn {
			t.Errorf("%+v at %d = %+v, want %q", c.p, c.place, l, c.want)
		}
	}
	m.ov.train.Running = false
	if l := m.pullLine(q, 2); l.waits != "the train: it is not running" || !l.warn {
		t.Errorf("stopped train: %+v", l)
	}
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
	m.ov.train.LastPulled = nil
	m.ov.doc.MergeMode.Mode = "none"
	if l := m.pullLine(gh.OpenPR{Number: 1}, 0); l.waits != "your yes: merge mode none" {
		t.Errorf("merge mode none: %+v", l)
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
		if tab, _ := m.pullTab(n, act); tab != nil {
			got = tab.ID
		}
		if got != want {
			t.Errorf("#%d's tab = %q, want %q", n, got, want)
		}
	}
	if tab, machine := m.pullTab(3090, act); tab == nil || tab.ID != "r:t1" || machine != "Remote" {
		t.Errorf("#3090's tab = %+v on %q, want the remote one", tab, machine)
	}
	// Else a waiting item about the PR leads to its tab.
	m.ov.doc.Waiting = []nilsson.Waiting{{Action: "Look", PR: 3301, Tab: "grill wizard-sessions"}}
	if tab, _ := m.pullTab(3301, act); tab == nil || tab.ID != "w:t5" {
		t.Errorf("#3301's tab = %+v, want the waiting item's", tab)
	}
	m.ov.doc = nil
	if tab, _ := m.pullTab(3301, nil); tab != nil {
		t.Errorf("a tab without the board files: %+v", tab)
	}
}

// The highlight covers the PR, not the card left of it, and the board opens
// below the column, at what waits on the user.
func TestPullSelection(t *testing.T) {
	m, _, _ := overviewTest(t)
	withCapacity(t, m, fullCapacity, false, nil)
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
