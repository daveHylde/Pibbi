package dash

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// waitTestJSON has each urgency, none, an unknown one, and old entries with
// only a what; its tabs are in the repo's workspace and in another.
const waitTestJSON = `{"version":1,"repo":"o/r","merge_mode":{"mode":"all"},"waiting":[
{"action":"Run the database login wizard","what":"Run the wizard for the production database logins, about 10 minutes","urgency":"red","issue":2969,"tab":"wizard: #2969 prod PG roles","unblocks":"production release and everything that waits for it","mail":"spec2969-owner"},
{"action":"Sign in to staging, one yes/no","urgency":"Yellow","issue":3317,"tab":"[2] kid-a","unblocks":"closing the staging checks"},
{"action":"Answer 3 questions","urgency":"grey","issue":2379,"tab":"[2] wizard:collect-david-s-decisi","unblocks":""},
{"action":"Unknown urgency","urgency":"crimson","tab":"herr-nilsson-r"},
{"what":"#3286 approve the privacy text and its legal basis, which is a long old entry that only has a what and must be cut on a narrow pane","tab":"kid-a"},
{"what":"close #44?","pr":44}]}`

// waitTestHerdr adds a wizard tab in another workspace to fakeHerdr's.
type waitTestHerdr struct {
	fakeHerdr
	noOthers bool
}

func (f *waitTestHerdr) run(cx context.Context, args ...string) ([]byte, error) {
	out, err := f.fakeHerdr.run(cx, args...)
	switch strings.Join(args, " ") {
	case "tab list --workspace w":
		return []byte(`{"result":{"tabs":[{"tab_id":"w:t1","label":"[1] herr-nilsson-r","agent_status":"idle"},` +
			`{"tab_id":"w:t2","label":"[2] kid-a","agent_status":"working"},{"tab_id":"w:t3","label":"[3] wizard: #2969 prod PG roles"}]}}`), nil
	case "tab list":
		if f.noOthers {
			return nil, errors.New("herdr failed")
		}
		return []byte(`{"result":{"tabs":[{"tab_id":"w:t2","workspace_id":"w","label":"[2] kid-a"},` +
			`{"tab_id":"v:t1","workspace_id":"v","label":"notes"},{"tab_id":"v:t2","workspace_id":"v","label":"wizard:collect-david-s-decisi"}]}}`), nil
	case "workspace list":
		return []byte(`{"result":{"workspaces":[{"workspace_id":"w","label":"[1] r","number":1},{"workspace_id":"v","label":"[2] name sweep","number":2}]}}`), nil
	}
	return out, err
}

func waitTest(t *testing.T, w int, noOthers bool) (*Model, *waitTestHerdr) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("XDG_STATE_HOME", dir)
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	dp, sp := boardFiles(t, dir, waitTestJSON, "")
	h := &waitTestHerdr{noOthers: noOthers}
	m := New(gh.New(&fakeRunner{empty: true}, "o/r"), "o/r", dp, sp)
	m.herdr = nilsson.Herdr{Run: h.run}
	m.Update(tea.WindowSizeMsg{Width: w, Height: 40})
	drive(t, m, m.Init())
	return m, h
}

// waitRows is the screen's waiting rows, colours kept.
func waitRows(m *Model) []string {
	var out []string
	for _, r := range m.rows {
		if r.wait != nil {
			out = append(out, r.lines...)
		}
	}
	return out
}

func TestWaitingTable(t *testing.T) {
	m, _ := waitTest(t, 250, false)
	s := screenText(m)
	for _, want := range []string{
		"▶ Waiting on you · 6",
		"█ 1  Run the database login wizard ", " [3] wizard: #2969 prod PG roles", " #2969   production release and everything that waits for it",
		"█ 2  Sign in to staging, one yes/no ", " [2] kid-a ",
		"█ 3  Answer 3 questions ", " ws2 [2] wizard:collect-david-s-decisi", // another workspace's tab is live
		"  4  Unknown urgency ", "  5  approve the privacy text", " #3286", "  6  close #44?", " PR #44",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	if strings.Contains(s, "no live tab") {
		t.Errorf("false no live tab:\n%s", s)
	}
}

// One line per item at every width, in the pane, unblocks the first to go.
func TestWaitingTableNeverWraps(t *testing.T) {
	for _, w := range []int{12, 20, 40, 60, 90, 120, 160, 250} {
		m, _ := waitTest(t, w, false)
		rows := 0
		for _, r := range m.rows {
			if r.wait == nil {
				continue
			}
			rows++
			if len(r.lines) != 1 || ansi.StringWidth(r.lines[0]) > max(10, w-2) {
				t.Errorf("width %d: row %q", w, r.lines)
			}
		}
		if rows != 6 {
			t.Errorf("width %d: %d rows, want 6", w, rows)
		}
		s := ansi.Strip(strings.Join(waitRows(m), "\n"))
		if w >= 40 && !strings.Contains(s, "#2969") {
			t.Errorf("width %d lost the task:\n%s", w, s)
		}
		if w == 60 && strings.Contains(s, "production") {
			t.Errorf("width 60 still has unblocks:\n%s", s)
		}
	}
}

func TestWaitWidths(t *testing.T) {
	for _, c := range []struct{ r, a, t, u, wa, wt, wu int }{
		{100, 30, 20, 20, 30, 20, 20}, // all fit
		{100, 30, 20, 90, 30, 20, 46}, // unblocks takes the rest
		{58, 30, 20, 90, 30, 20, 0},   // too little for unblocks: dropped
		{40, 30, 20, 90, 22, 16, 0},   // then the tab, then the action
		{150, 100, 20, 20, 100, 20, 20},
		{148, 90, 20, 60, 90, 20, 34}, // unblocks is cut before the action
		{100, 100, 20, 20, 78, 20, 0},
	} {
		if a, tb, u := waitWidths(c.r, c.a, c.t, c.u); a != c.wa || tb != c.wt || u != c.wu {
			t.Errorf("waitWidths(%d, %d, %d, %d) = %d %d %d, want %d %d %d", c.r, c.a, c.t, c.u, a, tb, u, c.wa, c.wt, c.wu)
		}
	}
}

// The mark carries the urgency's colour, on the selected row too; a missing or
// unknown urgency has no mark and no colour.
func TestWaitingUrgencyColours(t *testing.T) {
	was := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.ANSI)
	defer lipgloss.SetColorProfile(was)
	m, _ := waitTest(t, 120, false)
	rows := waitRows(m)
	for i, want := range []string{"\x1b[31m█", "\x1b[33m█", "\x1b[90m█"} {
		if !strings.HasPrefix(rows[i], want) {
			t.Errorf("row %d = %q, want it to start %q", i+1, rows[i], want)
		}
	}
	for _, r := range rows[3:] {
		if strings.Contains(r, "█") || strings.Contains(r, "\x1b[31m") {
			t.Errorf("row without a known urgency has a colour: %q", r)
		}
	}
	selectRow(t, m, "Run the database")
	if v := m.View(); !strings.Contains(v, "\x1b[31m█\x1b[0m\x1b[7m") {
		t.Errorf("the selected row lost its red mark:\n%q", v)
	}
}

// A tab whose workspaces could not be read is not called gone.
func TestWaitingTabUnknownIsNotGone(t *testing.T) {
	m, _ := waitTest(t, 160, true)
	if s := screenText(m); strings.Contains(s, "no live tab") || !strings.Contains(s, "wizard:collect-david-s-decisi") {
		t.Errorf("tab wrongly gone, or its name lost:\n%s", s)
	}
}

// A tab opened after the other workspaces were read is not called gone until
// they are read again.
func TestWaitingNewItemIsNotGoneYet(t *testing.T) {
	m, _ := waitTest(t, 160, false)
	if err := os.WriteFile(m.ov.decisions, []byte(`{"version":1,"repo":"o/r","waiting":[{"action":"new one","tab":"wizard: new"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "new one") || strings.Contains(s, "no live tab") {
		t.Errorf("before the tabs are read again:\n%s", s)
	}
	drive(t, m, m.ovLoad(true, false))
	if s := screenText(m); !strings.Contains(s, "no live tab: wizard: new") {
		t.Errorf("after:\n%s", s)
	}
}

func TestWaitingEnterFocusesOtherWorkspace(t *testing.T) {
	m, h := waitTest(t, 160, false)
	selectRow(t, m, "Answer 3 questions")
	key(t, m, "enter")
	if !h.has("tab focus v:t2") {
		t.Errorf("enter did not focus the tab: %v", h.calls)
	}
}

// i shows the item uncut; any key closes it.
func TestWaitingFullText(t *testing.T) {
	m, _ := waitTest(t, 90, false)
	selectRow(t, m, "Run the database")
	key(t, m, "i")
	s := strings.Join(strings.Fields(strings.ReplaceAll(screenText(m), "│", " ")), " ")
	for _, want := range []string{"about 10 minutes", "red: holds up the release or other running work now", "[3] wizard: #2969 prod PG roles", "production release and everything that waits for it", "spec2969-owner"} {
		if !strings.Contains(s, want) {
			t.Errorf("full text lacks %q:\n%s", want, screenText(m))
		}
	}
	key(t, m, "x")
	if m.modal != nil {
		t.Error("a key did not close the full text")
	}
	selectRow(t, m, "Answer 3 questions")
	key(t, m, "i")
	if s := screenText(m); !strings.Contains(s, "(workspace [2] name sweep)") {
		t.Errorf("full text does not name the workspace:\n%s", s)
	}
}

func TestWaitingSnapshotIsUncut(t *testing.T) {
	m, _ := waitTest(t, 90, false)
	s := m.Snapshot()
	for _, want := range []string{
		"1. Run the database login wizard · urgency red · tab [3] wizard: #2969 prod PG roles · task #2969 · unblocks production release and everything that waits for it · from mail: spec2969-owner · in full: Run the wizard for",
		"4. Unknown urgency · urgency not set · ", "must be cut on a narrow pane · urgency not set",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("snapshot missing %q:\n%s", want, s)
		}
	}
}

// A session whose issue is an upcoming item's, or a waiting row's, idles
// rightly; once neither names it, herr-nilsson hears of it again.
func TestIdleSessionOnUpcomingIsNotFlagged(t *testing.T) {
	for name, set := range map[string]func(d *nilsson.Doc){
		"issue": func(d *nilsson.Doc) { d.Upcoming = []nilsson.Upcoming{{Issue: 3200, Gate: "David: run"}} },
		"also":  func(d *nilsson.Doc) { d.Upcoming = []nilsson.Upcoming{{Issue: 1, Also: []int{3200}}} },
		"what":  func(d *nilsson.Doc) { d.Upcoming = []nilsson.Upcoming{{What: "#3200 wizard"}} },
		"waiting": func(d *nilsson.Doc) {
			d.Waiting = []nilsson.Waiting{{Issue: 3200, Action: "run it", Tab: "wizard: elsewhere"}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			m, _, h, now := watchModel(t)
			set(m.ov.doc)
			if l := actFor(m, "#3200 Idle one"); l.own != ownOK || l.stale != "" {
				t.Errorf("idle session = %+v, want it accounted for", l)
			}
			drive(t, m, m.watchCmd())
			*now = now.Add(time.Hour)
			drive(t, m, m.watchCmd())
			for _, s := range mails(h) {
				if strings.Contains(s, "idle spec3200-owner") {
					t.Errorf("mailed %q", s)
				}
			}
			m.ov.doc.Upcoming, m.ov.doc.Waiting = nil, nil
			if l := actFor(m, "#3200 Idle one"); l.own != ownIdle {
				t.Errorf("own = %v without the item, want ownIdle", l.own)
			}
		})
	}
}

// Another machine's tabs outside the repo's workspace count too, a machine
// that cannot be read says nothing, and one that is removed is forgotten.
func TestWaitingTabOnOtherMachine(t *testing.T) {
	m, h := waitTest(t, 160, false)
	machines, fail := `[{"label":"box","enabled":true}]`, false
	m.herdr.Run = func(cx context.Context, args ...string) ([]byte, error) {
		if j := strings.Join(args, " "); j == "machine list --json" {
			return []byte(machines), nil
		}
		if len(args) > 2 && args[0] == "--machine" {
			if fail {
				return nil, errors.New("unreachable")
			}
			return h.run(cx, args[2:]...)
		}
		return h.run(cx, args...)
	}
	m.ov.doc.Waiting = []nilsson.Waiting{
		{Machine: "box", Tab: "wizard:collect-david-s-decisi", What: "far"},
		{Machine: "box", Tab: "nowhere", What: "lost"},
	}
	place := func(want ...string) {
		t.Helper()
		m.ovRebuild()
		s := screenText(m)
		for _, w := range want {
			if !strings.Contains(s, w) {
				t.Errorf("missing %q:\n%s", w, s)
			}
		}
	}
	drive(t, m, m.ovLoad(true, true))
	place("box ws2 [2] wizard:collect-david-s-decisi", "box no live tab: nowhere")
	fail = true
	drive(t, m, m.ovLoad(true, true))
	place("box wizard:collect-david-s-decisi", "box nowhere")
	fail = false
	drive(t, m, m.ovLoad(true, true))
	machines = `[]`
	drive(t, m, m.ovLoad(true, true))
	place("box wizard:collect-david-s-decisi", "box nowhere")
}

// On a pane too short for it the full text scrolls to its last line, the
// foot staying in view.
func TestWaitingFullTextScrolls(t *testing.T) {
	m, _ := waitTest(t, 60, false)
	selectRow(t, m, "Run the")
	m.Update(tea.WindowSizeMsg{Width: 60, Height: 11})
	key(t, m, "i")
	if s := screenText(m); strings.Contains(s, "spec2969-owner") || !strings.Contains(s, "↑↓ lines 1-3 of") || !strings.Contains(s, "╰") {
		t.Fatalf("short pane:\n%s", s)
	}
	for range 30 {
		key(t, m, "down")
	}
	if s := screenText(m); !strings.Contains(s, "spec2969-owner") || !strings.Contains(s, "↑↓ lines") {
		t.Errorf("scrolled down:\n%s", s)
	}
	for range 30 {
		key(t, m, "up")
	}
	if s := screenText(m); !strings.Contains(s, "lines 1-3 of") {
		t.Errorf("scrolled up:\n%s", s)
	}
	m.modal.update(m, tea.WindowSizeMsg{})
	key(t, m, "x")
	if m.modal != nil {
		t.Error("another key did not close it")
	}
}

// An item that is only a ticket still says so; the full text names the task's
// title and the PR, and finds the tab when the row had none.
func TestWaitingDetailAndBareTicket(t *testing.T) {
	m, _ := waitTest(t, 160, false)
	if a := waitAction(nilsson.Waiting{What: "#44"}); a != "#44" {
		t.Errorf("action = %q, want the ticket", a)
	}
	m.ov.board = []forge.Issue{{Number: 7, Title: "The title"}}
	w := nilsson.Waiting{Action: "do it", Issue: 7, PR: 9, Tab: "nowhere"}
	s := fmt.Sprint(m.waitDetail(ovRow{wait: &w}))
	for _, want := range []string{"[task #7 The title]", "[PR #9]", "nowhere"} {
		if !strings.Contains(s, want) {
			t.Errorf("detail lacks %q: %s", want, s)
		}
	}
}

func TestWaitingSnapshotMarksUnranked(t *testing.T) {
	m, _ := waitTest(t, 160, false)
	if err := os.WriteFile(m.ov.decisions, []byte(`{"version":1,"repo":"o/r"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if s := m.Snapshot(); !strings.Contains(s, "– run the wizard · unranked: live from herdr, not on the decisions file yet · tab [3] wizard: #2969 prod PG roles") {
		t.Errorf("snapshot:\n%s", s)
	}
}
