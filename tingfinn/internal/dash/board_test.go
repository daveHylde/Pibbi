package dash

import (
	"context"
	"errors"
	"fmt"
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

const fullCapacity = "heavy 1/2 busy, 0 waiting, recent wait 4s · cpu psi some avg60 12% · mem avail 30G · agents.slice 26G · verdict: go"

func withCapacity(t *testing.T, m *Model, line string, hold bool, err error) {
	t.Helper()
	m.CapacityScript = "cap.sh"
	m.capacity = func(context.Context, string) (string, bool, error) { return line, hold, err }
	drive(t, m, m.capacityLoad())
}

// The dashboard's cards sit side by side on a wide pane and two to a row on a
// narrow one, no line wider than the pane.
func TestDashCardsCollapseOnANarrowPane(t *testing.T) {
	m, _, _ := overviewTest(t)
	withCapacity(t, m, fullCapacity, false, nil)
	for _, c := range []struct {
		w       int
		row     []string // cards that share a line
		apart   [2]string
		apartOK bool
	}{
		{100, []string{"CAPACITY", "ACTIONS", "MERGE TRAIN"}, [2]string{}, false},
		{60, []string{"CAPACITY", "ACTIONS"}, [2]string{"ACTIONS", "MERGE TRAIN"}, true},
		{30, []string{"CAPACITY"}, [2]string{"CAPACITY", "ACTIONS"}, true},
	} {
		m.Update(tea.WindowSizeMsg{Width: c.w, Height: 50})
		v := ansi.Strip(m.View())
		for _, l := range strings.Split(v, "\n") {
			if ansi.StringWidth(l) > c.w {
				t.Errorf("w=%d: line wider than the pane: %q", c.w, l)
			}
		}
		if !sameLine(v, c.row...) {
			t.Errorf("w=%d: %v not on one line:\n%s", c.w, c.row, v)
		}
		if c.apartOK && sameLine(v, c.apart[:]...) {
			t.Errorf("w=%d: %v share a line:\n%s", c.w, c.apart, v)
		}
	}
}

func sameLine(s string, words ...string) bool {
	for _, l := range strings.Split(s, "\n") {
		all := true
		for _, w := range words {
			all = all && strings.Contains(l, w)
		}
		if all {
			return true
		}
	}
	return false
}

func TestCapacityCardBars(t *testing.T) {
	old := memTotalGB
	defer func() { memTotalGB = old }()
	memTotalGB = func() int { return 60 }
	m, _, _ := overviewTest(t)
	withCapacity(t, m, fullCapacity, false, nil)
	s := screenText(m)
	for _, want := range []string{"CAPACITY  ● go", "heavy ████░░░ 1/2", "cpu   █░░░░░░ 12%", "mem   ████░░░ 30G free", "agents 26G · wait 4s"} {
		if !strings.Contains(s, want) {
			t.Errorf("capacity card missing %q:\n%s", want, s)
		}
	}
	withCapacity(t, m, "heavy 2/2 busy, 0 waiting · verdict: go", false, nil)
	if s := screenText(m); !strings.Contains(s, "heavy ███████ 2/2") {
		t.Errorf("full heavy slots:\n%s", s)
	}
	withCapacity(t, m, "heavy 2/2 busy, 1 waiting · cpu psi some avg60 70% · mem avail 12G · verdict: hold (cpu psi 70%)", true, nil)
	if s := screenText(m); !strings.Contains(s, "CAPACITY  ▲ hold") || !strings.Contains(s, "cpu   █████░░ 70%") || !strings.Contains(s, "hold (cpu psi 70%)") {
		t.Errorf("hold card:\n%s", s)
	}
	withCapacity(t, m, "cpu psi some avg60 5% · sessions 1/3 · verdict: go", false, nil)
	if s := screenText(m); !sameLine(s, "specs ", "1/3") {
		t.Errorf("no implementation sessions bar:\n%s", s)
	}
	withCapacity(t, m, "sessions 3/3 · verdict: hold (sessions 3/3)", true, nil)
	if s := screenText(m); !strings.Contains(s, "specs ███████ 3/3") || !strings.Contains(s, "hold (sessions 3/3)") {
		t.Errorf("sessions at the ceiling:\n%s", s)
	}
	memTotalGB = func() int { return 0 }
	withCapacity(t, m, "mem avail 3G · verdict: hold (mem 3G)", true, nil)
	if s := screenText(m); !strings.Contains(s, "mem   3G free") {
		t.Errorf("memory without its total:\n%s", s)
	}
	withCapacity(t, m, "something new", false, nil)
	if s := screenText(m); !strings.Contains(s, "something new") {
		t.Errorf("an unparsed line is not shown as is:\n%s", s)
	}
	withCapacity(t, m, "", false, errors.New("boom"))
	if s := screenText(m); !strings.Contains(s, "CAPACITY  ✘ error") || !strings.Contains(s, "capacity: boom") {
		t.Errorf("capacity error:\n%s", s)
	}
	if n := old(); n <= 0 {
		t.Errorf("memTotalGB() = %d on a machine with /proc/meminfo", n)
	}
	if n := memTotal("MemFree: 1 kB\nMemTotal:       65011712 kB\n"); n != 62 {
		t.Errorf("memTotal = %d, want 62", n)
	}
	if n := memTotal(""); n != 0 {
		t.Errorf("memTotal of nothing = %d", n)
	}
}

func TestParseCapacity(t *testing.T) {
	c, ok := parseCapacity("heavy 2/2 busy, 1 waiting · cpu psi some avg60 70% · mem avail 5G · verdict: hold (cpu psi 70%, mem 5G)")
	if !ok || c.busy != 2 || c.slots != 2 || c.waiting != 1 || c.psi != 70 || c.memGB != 5 || c.hasAgents || c.hasWait ||
		c.verdict != "hold (cpu psi 70%, mem 5G)" {
		t.Errorf("parseCapacity = %+v, %v", c, ok)
	}
	if _, ok := parseCapacity("verdict: go"); ok {
		t.Error("a line with no loads parsed")
	}
}

// The merge mode is one row of the merge train card, under its title.
func TestMergeModeRow(t *testing.T) {
	m, _, _ := overviewTest(t)
	for mode, want := range map[string]string{"all": "■ all · queues every ready PR", "none": "■ none · every PR comes to you", "odd": "■ odd"} {
		m.ov.doc.MergeMode.Mode, m.ov.doc.MergeMode.SetAt = mode, ""
		m.ovRebuild()
		if s := screenText(m); !strings.Contains(s, want) {
			t.Errorf("mode %s: missing %q:\n%s", mode, want, s)
		}
	}
	m.ov.doc.MergeMode.Mode = "odd"
	lines := m.trainCard()
	if len(lines) < 2 || !strings.HasPrefix(ansi.Strip(lines[1]), "■ odd") {
		t.Errorf("mode is not the train card's second row: %q", lines)
	}
	m.ov.doc = nil
	if lines := m.trainCard(); strings.Contains(ansi.Strip(strings.Join(lines, "\n")), "■ odd") {
		t.Errorf("mode row without the board files: %q", lines)
	}
}

func TestTrainCard(t *testing.T) {
	m, _, _ := overviewTest(t)
	now := time.Date(2026, 12, 19, 22, 0, 0, 0, time.Local)
	m.now = func() time.Time { return now }
	start, stop := now.Add(-time.Hour), now.Add(time.Hour)
	m.ov.train = &nilsson.Train{Running: true, StartedAt: start, StopsAt: stop,
		LastPulled: &nilsson.Event{PR: 39, At: time.Now(), Reason: "CI failing"}}
	m.ov.prs = []gh.OpenPR{{Number: 7, Title: "Auto", AutoMerge: true}}
	m.ovRebuild()
	s := screenText(m)
	for _, want := range []string{"21:00 ████░░░ 23:00", "⇶ 0 queued", "✘ pulled #39 · now: CI failing", "⚠ #7 queued, not in its queue"} {
		if !strings.Contains(s, want) {
			t.Errorf("train card missing %q:\n%s", want, s)
		}
	}
	m.ov.train = &nilsson.Train{Running: true, StartedAt: start}
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "since 21:00") {
		t.Errorf("no start time:\n%s", s)
	}
	m.ov.trainErr = "bad status.json"
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "MERGE TRAIN  ✘ error") || !strings.Contains(s, "bad status.json") ||
		!strings.Contains(s, "⚠ #7 queued, not in its queue") {
		t.Errorf("train error:\n%s", s)
	}
}

// A failed runs call shows on the Actions card, and the next good one clears it.
func TestActionsLoadError(t *testing.T) {
	m, f, _ := overviewTest(t)
	f.fail = "api repos/o/r/actions/runs"
	drive(t, m, m.ovLoad(false, true))
	if s := screenText(m); !strings.Contains(s, "ACTIONS  ✘ error") || !strings.Contains(s, "gh failed") {
		t.Errorf("runs error not shown:\n%s", s)
	}
	f.fail = ""
	drive(t, m, m.ovLoad(false, true))
	if m.ov.runsErr != "" || len(m.ov.runs) != 1 {
		t.Errorf("good load: err %q, runs %v", m.ov.runsErr, m.ov.runs)
	}
}

func TestPlainTabUnaccounted(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ov.tabs = map[string][]nilsson.Tab{"": {{Pos: 1, Label: "shell"}}}
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "\n! shell ") || !strings.Contains(s, "unaccounted: no owner") {
		t.Errorf("plain tab:\n%s", s)
	}
}

// The Actions card lists the repo's workflow runs worth a look: failures not
// since fixed (newest first), slow runs, queued runs, then running ones, each
// with its duration, start time, workflow and PR or branch.
func TestActionsCard(t *testing.T) {
	m, _, _ := overviewTest(t)
	now := time.Date(2026, 12, 21, 22, 0, 0, 0, time.Local)
	m.now = func() time.Time { return now }
	at := func(min int) time.Time { return now.Add(time.Duration(min) * time.Minute) }
	run := func(wf, branch string, pr int, status, concl string, created, started, updated int) gh.Run {
		return gh.Run{Workflow: wf, Branch: branch, PR: pr, Status: status, Conclusion: concl, Created: at(created), Started: at(started), Updated: at(updated)}
	}
	m.ov.runs = []gh.Run{
		run("CI", "feat/a", 42, "in_progress", "", -4, -4, -1),
		run("Deploy", "main", 0, "queued", "", -10, -10, -10),
		run("CI", "main", 0, "in_progress", "", -60, -60, -1),
		run("Build", "feat/b", 0, "in_progress", "", -20, -20, -1),
		run("Lint", "feat/y", 0, "completed", "failure", -33, -33, -30),
		run("Lint", "feat/y", 0, "completed", "failure", -50, -50, -48),
		run("CI", "feat/z", 0, "completed", "success", -70, -70, -60),
		run("CI", "feat/z", 0, "completed", "failure", -90, -90, -80),
		run("CI", "old", 0, "completed", "failure", -2000, -2000, -1990),
		run("CI", "feat/c", 0, "completed", "cancelled", -5, -5, -4),
	}
	m.ovRebuild()
	var got []string
	for _, l := range m.actionsCard() {
		got = append(got, ansi.Strip(l))
	}
	want := []string{
		"ACTIONS  ✘1 ▲1 ◌1 ●2",
		"✘ 3m 21:27 failed Lint feat/y",
		"▲ 1h00m 21:00 CI main",
		"◌ 10m 21:50 queued Deploy main",
		"● 20m 21:40 Build feat/b",
		"● 4m 21:56 CI #42",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("actions card =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	var many []gh.Run
	for i := range 9 {
		many = append(many, run("CI", fmt.Sprintf("b%d", i), 0, "queued", "", -i, -i, -i))
	}
	m.ov.runs = many
	if c := m.actionsCard(); len(c) != 1+actionsMax+1 || ansi.Strip(c[len(c)-1]) != "+3 more" || ansi.Strip(c[1]) != "◌ 8m 21:52 queued CI b8" {
		t.Errorf("overflow: %q", c)
	}
	m.ov.runs = []gh.Run{run("CI", "x", 0, "queued", "", 0, 0, 0)}
	if c := m.actionsCard(); ansi.Strip(c[1]) != "◌ 0s 22:00 queued CI x" {
		t.Errorf("just queued: %q", c)
	}
	m.ov.runs = []gh.Run{}
	if c := strings.Join(m.actionsCard(), "\n"); !strings.Contains(ansi.Strip(c), "ACTIONS  ✔ quiet") || !strings.Contains(c, "nothing running or failing") {
		t.Errorf("quiet card: %q", c)
	}
	m.ov.runsErr = "gh: rate limited"
	if c := ansi.Strip(strings.Join(m.actionsCard(), "\n")); c != "ACTIONS  ✘ error\ngh: rate limited" {
		t.Errorf("error card: %q", c)
	}
	m.ov.runsErr, m.ov.runs = "", nil
	if c := ansi.Strip(strings.Join(m.actionsCard(), "\n")); c != "ACTIONS  checking…" {
		t.Errorf("loading card: %q", c)
	}
}

func TestKidDesc(t *testing.T) {
	for _, c := range []struct {
		k    *nilsson.Kid
		want string
	}{
		{nil, ""},
		{&nilsson.Kid{Issue: 5}, "#5"},
		{&nilsson.Kid{Issue: 5, Title: "Search"}, "Search"},
		{&nilsson.Kid{Role: "spec"}, "spec:"},
	} {
		if got := kidDesc(c.k); got != c.want {
			t.Errorf("kidDesc(%+v) = %q, want %q", c.k, got, c.want)
		}
	}
}

func TestRefsStart(t *testing.T) {
	for s, want := range map[string]int{
		"plain prose":           11,
		"go (a) then (b)":       len("go (a) then "),
		"nested (a (b) c)":      len("nested "),
		"(all refs)":            len("(all refs)"),
		"unbalanced b)":         len("unbalanced b)"),
		"word(x) ":              len("word"),
		"(lead) body (t1) (t2)": len("(lead) body "),
	} {
		if got := refsStart(s); got != want {
			t.Errorf("refsStart(%q) = %d, want %d", s, got, want)
		}
	}
}

func TestBarAndPlural(t *testing.T) {
	if b := ansi.Strip(bar(0.01, 7, okSt)); b != "█░░░░░░" {
		t.Errorf("a sliver shows nothing: %q", b)
	}
	if b := ansi.Strip(bar(2, 7, okSt)); b != "███████" {
		t.Errorf("over full: %q", b)
	}
	if plural(1, "step") != "1 step" || plural(3, "step") != "3 steps" {
		t.Error("plural")
	}
}

// Upcoming is a compact list: the count in its heading, one selectable line per
// item with its leading ticket refs and title bold, then what it waits for
// dimmed after an arrow, cut to the pane and never wrapped.
func TestUpcomingRows(t *testing.T) {
	us := []nilsson.Upcoming{
		{What: "#3174 Gitea + WireGuard apply", WaitsFor: "#3068 apply"},
		{What: "Staging testers in KC", WaitsFor: "a wizard"},
		{What: "#2987 #2871 SOPS per namespace"},
		{What: "#3105 legacy_login=false", WaitsFor: "a day with no sessions at all, which may take a while"},
	}
	b := &ovBuilder{w: 72}
	b.upcomingRows(&nilsson.Doc{Upcoming: us}, nil)
	var got []string
	for _, r := range b.rows {
		if len(r.lines) != 1 {
			t.Fatalf("row %q wraps: %q", r.key, r.lines)
		}
		got = append(got, ansi.Strip(r.lines[0]))
	}
	want := []string{
		"Upcoming · 4",
		"· #3174 Gitea + WireGuard apply   ← #3068 apply",
		"· Staging testers in KC           ← a wizard",
		"· #2987 #2871 SOPS per namespace",
		"· #3105 legacy_login=false        ← a day with no sessions at all, whi…",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("upcoming =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if !b.rows[0].head || !b.rows[1].sel || b.rows[1].issue != 3174 || b.rows[2].issue != 0 || b.rows[3].issue != 2987 {
		t.Errorf("rows: %+v", b.rows)
	}
	if ref := rowRef(b.rows[2]); !strings.HasPrefix(ref, "upcoming item (") {
		t.Errorf("rowRef = %q", ref)
	}

	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	b = &ovBuilder{w: 72}
	b.upcomingRows(&nilsson.Doc{Upcoming: us}, nil)
	l := b.rows[1].lines[0]
	for _, part := range []string{titleSt.Render("#3174"), bold.Render("Gitea + WireGuard apply"), dim.Render("← #3068 apply")} {
		if !strings.Contains(l, part) {
			t.Errorf("line %q lacks %q", l, part)
		}
	}
}

// Refs stuck to text are not a ticket; an item of refs alone has no title; a
// long title moves the arrow column no further than half the pane.
func TestUpcomingRowsEdges(t *testing.T) {
	b := &ovBuilder{w: 40}
	b.upcomingRows(&nilsson.Doc{Upcoming: []nilsson.Upcoming{
		{What: "#3174: Gitea apply", WaitsFor: "x"},
		{What: "#12abc thing", WaitsFor: "y"},
		{What: "#5", WaitsFor: "z"},
		{What: "a title much longer than half the pane", WaitsFor: "w"},
	}}, nil)
	var got []string
	for _, r := range b.rows[1:] {
		got = append(got, ansi.Strip(r.lines[0]))
	}
	want := []string{
		"· #3174: Gitea apply  ← x",
		"· #12abc thing        ← y",
		"· #5                  ← z",
		"· a title much longer than half the pa…",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("upcoming =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if b.rows[1].issue != 0 || b.rows[2].issue != 0 || b.rows[3].issue != 5 {
		t.Errorf("issues: %d %d %d", b.rows[1].issue, b.rows[2].issue, b.rows[3].issue)
	}
}

// The 5h meter turns red where capacity.sh holds by default: at 100 % used, not before.
func TestUsageMeterColour(t *testing.T) {
	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	m, _, _ := overviewTest(t)
	for usage, st := range map[string]lipgloss.Style{"79%": okSt, "80%": warnSt, "99%": warnSt, "100%": errSt} {
		withCapacity(t, m, "heavy 0/2 busy, 0 waiting · usage window "+usage+" · verdict: go", false, nil)
		if card := strings.Join(m.capacityCard(), "\n"); !strings.Contains(card, st.Render(usage)) {
			t.Errorf("5h meter at %s has the wrong colour:\n%q", usage, card)
		}
	}
}
