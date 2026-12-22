package dash

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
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
		"▶ Waiting on you · 4",
		"● Run the database login wizard ", " [3] wizard: #2969 prod PG roles",
		"● Sign in to staging, one yes/no ", " [2] kid-a #3317", // no ticket in the tab's name: the item's follows it
		"● Answer 3 questions ", " ws2 [2] wizard:collect-david-s-decisi #2379", // another workspace's tab is live
		"○ Unknown urgency ", "  approve the privacy text", " [2] kid-a #3286",
		"not ready: no live tab", "○ close #44?", " no tab",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	for _, not := range []string{"no live tab: ", "roles #2969", "unblocks", "production release", "unranked", "1  Run"} {
		if strings.Contains(s, not) {
			t.Errorf("has %q:\n%s", not, s)
		}
	}
}

// One line per item at every width, in the pane, both columns on it.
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
		if s := ansi.Strip(strings.Join(waitRows(m), "\n")); w >= 40 && (!strings.Contains(s, "[3] wizard") || !strings.Contains(s, "Run the")) {
			t.Errorf("width %d lost the action or the tab:\n%s", w, s)
		}
	}
}

func TestWaitWidths(t *testing.T) {
	for _, c := range []struct{ r, a, t, wa, wt int }{
		{100, 30, 20, 30, 20},  // both fit
		{50, 30, 40, 28, 20},   // the tab first, down to two fifths
		{60, 30, 40, 30, 28},   // the tab takes what the action leaves
		{100, 100, 20, 78, 20}, // a short tab stays whole
		{100, 100, 90, 58, 40}, // both too long
	} {
		if a, tb := waitWidths(c.r, c.a, c.t); a != c.wa || tb != c.wt {
			t.Errorf("waitWidths(%d, %d, %d) = %d %d, want %d %d", c.r, c.a, c.t, a, tb, c.wa, c.wt)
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
	for i, want := range []string{"\x1b[31m●", "\x1b[33m●", "\x1b[90m●"} {
		if !strings.HasPrefix(rows[i], want) {
			t.Errorf("row %d = %q, want it to start %q", i+1, rows[i], want)
		}
	}
	for _, r := range rows[3:] {
		if strings.Contains(r, "○") {
			continue // not ready
		}
		if strings.Contains(r, "●") || strings.Contains(r, "\x1b[31m") {
			t.Errorf("row without a known urgency has a colour: %q", r)
		}
	}
	selectRow(t, m, "Run the database")
	if v := m.View(); !strings.Contains(v, "\x1b[31m●\x1b[0m\x1b[7m") {
		t.Errorf("the selected row lost its red mark:\n%q", v)
	}
}

// A tab whose workspaces could not be read is not called gone.
func TestWaitingTabUnknownIsNotGone(t *testing.T) {
	m, _ := waitTest(t, 160, true)
	if s := screenText(m); strings.Contains(s, "no live tab: ") || !strings.Contains(s, "wizard:collect-david-s-decisi") {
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

// A load that started before the files changed does not settle a new item's tab.
func TestWaitingLoadUnderAChangeSettlesNothing(t *testing.T) {
	m, _ := waitTest(t, 160, false)
	load := m.ovLoad(true, false)
	if err := os.WriteFile(m.ov.decisions, []byte(`{"version":1,"repo":"o/r","waiting":[{"action":"new one","tab":"wizard: new"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	drive(t, m, load)
	if s := screenText(m); !strings.Contains(s, "new one") || strings.Contains(s, "no live tab") {
		t.Errorf("after the older load:\n%s", s)
	}
	drive(t, m, m.ovLoad(true, false))
	if s := screenText(m); !strings.Contains(s, "no live tab: wizard: new") {
		t.Errorf("after a new one:\n%s", s)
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
		"– Unknown urgency · NOT READY: it is herr-nilsson's own tab: the question opens in the tab of the session that owns the work · ", "– close #44? · NOT READY: it names no tab · urgency not set · tab no tab · task PR #44", "must be cut on a narrow pane · urgency not set",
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

// promptTest is waitTest with herdr's panes: kid-a's agent shows screen, the
// wizard tab's I/O pane runs a script that sleeps in wchan, and the other
// workspace's wizard agent is as status says.
type promptTest struct {
	screen, wchan, status string
}

func (p *promptTest) model(t *testing.T) (*Model, *waitTestHerdr) {
	m, h := waitTest(t, 160, false)
	m.herdr = nilsson.Herdr{
		Run: func(cx context.Context, args ...string) ([]byte, error) {
			out, err := h.run(cx, args...)
			switch strings.Join(args, " ") {
			case "pane list":
				return []byte(`{"result":{"panes":[{"pane_id":"p1","tab_id":"w:t1","agent":"pi","agent_status":"idle"},` +
					`{"pane_id":"p2","tab_id":"w:t2","agent":"pi","agent_status":"working"},{"pane_id":"p3","tab_id":"w:t3"},` +
					`{"pane_id":"p4","tab_id":"v:t2","agent":"pi","agent_status":"` + p.status + `"}]}}`), nil
			case "pane read p2 --source visible":
				return []byte(p.screen), nil
			case "pane process-info --pane p3":
				return []byte(`{"result":{"process_info":{"shell_pid":7,"foreground_processes":[{"pid":8,"argv":["bash","x.sh"]}]}}}`), nil
			}
			return out, err
		},
		Wchan: func(int) (string, error) { return p.wchan, nil },
	}
	drive(t, m, m.ovLoad(true, false))
	return m, h
}

// An item is ready while its tab has a question, a dialog or a prompt open;
// without one it goes dimmed to the bottom, and comes back once there is one.
// One naming herr-nilsson's own tab is never ready: no question sits there.
func TestWaitingReadyOnlyWithAnOpenPrompt(t *testing.T) {
	p := &promptTest{screen: "thinking…", wchan: "do_wait", status: "working"}
	m, _ := p.model(t)
	s := screenText(m)
	at := func(x string) int { return strings.Index(s, x) }
	if at("○ Unknown urgency") < 0 || at("not ready:") < 0 || at("○ Run the database") < at("not ready:") || at("○ Sign in") < 0 || at("○ Answer 3") < 0 {
		t.Fatalf("nothing is open, yet:\n%s", s)
	}
	selectRow(t, m, "Sign in to staging")
	key(t, m, "i")
	if s := screenText(m); !strings.Contains(s, "no question or prompt is open in its tab") {
		t.Errorf("the full text does not say why:\n%s", s)
	}
	key(t, m, "x")
	selectRow(t, m, "Unknown urgency")
	key(t, m, "i")
	if s := screenText(m); !strings.Contains(s, "it is herr-nilsson's own tab") {
		t.Errorf("the full text does not say why:\n%s", s)
	}
	key(t, m, "x")

	p.screen = " → OK\n   Abort\n\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n\n────\n opus\n"
	p.wchan, p.status = "wait_woken", "blocked"
	drive(t, m, m.ovLoad(true, false))
	s = screenText(m)
	for _, want := range []string{"▶ Waiting on you · 4", "● Run the database", "● Sign in", "● Answer 3", "○ Unknown urgency"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
}

// herr-nilsson is mailed once about an item that is not ready, after the
// grace, and again only when it was ready in between.
func TestWatchMailsAnItemThatIsNotReadyOnce(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.doc.Plan = nil
	m.ov.others, m.ov.othersOld = map[string][]nilsson.Tab{"": {}, "Remote": {}}, nil
	m.ov.doc.Waiting = []nilsson.Waiting{{Action: "Sign in", Tab: "#3200 Idle one"}, {Action: "Lost", Tab: "gone tab"}, {Action: "Bare"}, {Action: "Bare"}, {Action: "Far", Tab: "far tab", Machine: "Remote"}}
	last := &m.ov.tabs[""][len(m.ov.tabs[""])-1]
	last.Prompt = nilsson.PromptNone
	notReady := func() (out []string) {
		drive(t, m, m.watchCmd())
		for _, s := range mails(h) {
			if strings.Contains(s, "not ready in Waiting on you") {
				out = append(out, s)
			}
		}
		return out
	}
	if got := notReady(); len(got) != 0 {
		t.Fatalf("mailed before the grace: %q", got)
	}
	*now = now.Add(3 * time.Minute)
	notReady()
	want := []string{
		`from tingfinn: not ready in Waiting on you: "Sign in" (tab "#3200 Idle one"): no question or prompt is open in its tab`,
		`from tingfinn: not ready in Waiting on you: "Lost" (tab "gone tab"): its tab does not exist`,
		`from tingfinn: not ready in Waiting on you: "Bare": it names no tab`,
		`from tingfinn: not ready in Waiting on you: "Far" (tab "far tab" on Remote): its tab does not exist`,
	}
	if got := notReady(); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("mails = %q, want %q", got, want)
	}
	// A moment herdr cannot tell (the files changed, a read failed) is no change.
	last.Prompt, m.ov.othersOld = nilsson.PromptUnknown, map[string]bool{"": true, "Remote": true}
	notReady()
	last.Prompt, m.ov.othersOld = nilsson.PromptNone, nil
	notReady()
	*now = now.Add(3 * time.Minute)
	if got := notReady(); len(got) != len(want) {
		t.Fatalf("told again after an unknown read: %q", got)
	}
	last.Prompt = nilsson.PromptOpen
	notReady()
	last.Prompt = nilsson.PromptNone
	notReady()
	*now = now.Add(3 * time.Minute)
	if got := notReady(); len(got) != 5 {
		t.Errorf("not told again after it was ready: %q", got)
	}
}

// A wizard tab no item names waits on the user only while something is open.
func TestWizardTabBetweenStepsDoesNotWait(t *testing.T) {
	m, _, _, _ := watchModel(t)
	tab := nilsson.Tab{ID: "w:t7", Pos: 7, Label: "wizard: keys", Status: "working", Agents: []string{"wizard-keys"}, Prompt: nilsson.PromptNone}
	for _, c := range []struct {
		status string
		prompt nilsson.Prompt
		own    tabOwn
		live   int
	}{
		{"working", nilsson.PromptNone, ownOK, 0},
		{"idle", nilsson.PromptNone, ownIdle, 0},
		{"idle", nilsson.PromptOpen, ownWait, 1},
		{"working", nilsson.PromptUnknown, ownWait, 1},
	} {
		tab.Status, tab.Prompt = c.status, c.prompt
		m.ov.tabs[""] = []nilsson.Tab{tab}
		if l := actFor(m, "wizard: keys"); l.own != c.own {
			t.Errorf("%s, prompt %d: own = %v, want %v", c.status, c.prompt, l.own, c.own)
		}
		if n := len(m.liveWaiting(nil)); n != c.live {
			t.Errorf("%s, prompt %d: %d live waits, want %d", c.status, c.prompt, n, c.live)
		}
	}
}

// Its issue on upcoming, a wizard tab with nothing open idles rightly.
func TestIdleWizardOnUpcomingIsNotFlagged(t *testing.T) {
	m, _, _, _ := watchModel(t)
	const lb = "wizard: #2969 PG roles"
	m.ov.tabs[""] = []nilsson.Tab{{ID: "w:t7", Pos: 7, Label: lb, Status: "idle", Agents: []string{"wizard-pg"}, Prompt: nilsson.PromptNone}}
	if l := actFor(m, lb); l.own != ownIdle {
		t.Errorf("own = %v without the item, want ownIdle", l.own)
	}
	m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 2969, Gate: "David: run"}}
	if l := actFor(m, lb); l.own != ownOK {
		t.Errorf("own = %v with it, want ownOK", l.own)
	}
	m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "wizard-pg"}) // a listed session without its issue
	if l := actFor(m, lb); l.own != ownOK {
		t.Errorf("own = %v for a listed session, want ownOK", l.own)
	}
	m.ov.doc.Kids = m.ov.doc.Kids[:len(m.ov.doc.Kids)-1]
	m.ov.tabs[""][0].Agents = nil // its agent left: nobody's tab
	if l := actFor(m, lb); l.own != ownNone {
		t.Errorf("own = %v without an agent, want ownNone", l.own)
	}
}

// Upcoming says "with you now" of a ready item only.
func TestUpcomingRootNotReady(t *testing.T) {
	why := ""
	b := &ovBuilder{w: 90, notReady: func(w nilsson.Waiting) string {
		if w.Tab == "ready" {
			return ""
		}
		return why
	}}
	d := &nilsson.Doc{Waiting: []nilsson.Waiting{{Issue: 5, Action: "approve"}}}
	if l, ok := b.upRoot(d, nil, 5); !ok || l.note != "with you now" || l.g.mark != "▶" {
		t.Errorf("ready: %+v", l)
	}
	why = "it names no tab"
	if l, ok := b.upRoot(d, nil, 5); !ok || l.note != "not ready for you" || l.g.mark != notReadyMark {
		t.Errorf("not ready: %+v", l)
	}
	d.Waiting = append(d.Waiting, nilsson.Waiting{Issue: 5, Action: "still not"}, nilsson.Waiting{Issue: 5, Action: "answer", Tab: "ready"})
	if l, ok := b.upRoot(d, nil, 5); !ok || l.note != "with you now" || l.title != "answer" {
		t.Errorf("a ready row after ones that are not: %+v", l)
	}

	// In the snapshot, by the board's own reading.
	m, _ := waitTest(t, 160, false)
	if err := os.WriteFile(m.ov.decisions, []byte(`{"version":1,"repo":"o/r","waiting":[{"action":"approve","issue":5}],`+
		`"upcoming":[{"what":"after it","after":[{"issue":5,"on":"merge"}]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if s := m.Snapshot(); !strings.Contains(s, "not ready for you") {
		t.Errorf("the tree does not say so:\n%s", s)
	}
}

// With no board (a decisions file that is not JSON) herdr's rows are still
// drawn: every key works on them, and an answer goes to herr-nilsson alone.
func TestKeysWithoutABoard(t *testing.T) {
	m, h := waitTest(t, 160, false)
	if err := os.WriteFile(m.ov.decisions, []byte(`{`), 0o600); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	m.ovRebuild()
	if m.ov.doc != nil {
		t.Fatal("the board still reads")
	}
	i := slices.IndexFunc(m.rows, func(r ovRow) bool { return r.sel && r.wait != nil })
	if i < 0 {
		t.Fatalf("no waiting row:\n%s", screenText(m))
	}
	for _, k := range []string{"i", "esc", "M", "esc", "t", "esc", "e", "n", "x", "n", "?", "esc", "enter", "w", "hi", "esc", "a"} {
		m.cur = i
		key(t, m, k)
	}
	key(t, m, "yes")
	key(t, m, "ctrl+s")
	if !h.has("agent prompt herr-nilsson-r user answers ▶ ") {
		t.Errorf("herr-nilsson was not told: %v", h.calls)
	}
}
