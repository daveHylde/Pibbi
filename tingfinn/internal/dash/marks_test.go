package dash

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
)

func marksBoard(t *testing.T) *Model {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	m, _ := boardWaitTest(t, 160)
	m.loadWatch()
	return m
}

func incident(m *Model, key, text string, a *about) {
	m.watch.problems[key] = &problem{Since: m.now(), Text: text, Told: incidentAfter, About: a}
}

// squeezed is the board line holding text, spaces collapsed.
func squeezed(t *testing.T, m *Model, text string) string {
	t.Helper()
	return strings.Join(strings.Fields(ansi.Strip(boardRowOf(t, m, text).lines[0])), " ")
}

// aboutText is what i shows about the line holding text.
func aboutText(t *testing.T, m *Model, text string) string {
	t.Helper()
	r := boardRowOf(t, m, text)
	m.cur = slices.IndexFunc(m.rows, func(o ovRow) bool { return o.key == r.key })
	key(t, m, "i")
	box, ok := m.modal.(*waitModal)
	if !ok {
		t.Fatalf("no full text for %q", text)
	}
	m.modal = nil
	var b strings.Builder
	for _, l := range box.lines {
		b.WriteString(l[0] + ": " + l[1] + "\n")
	}
	return b.String()
}

func TestAnIncidentMarksTheLineItIsAbout(t *testing.T) {
	m := marksBoard(t)
	m.ov.prs = []gh.OpenPR{{Number: 77, Title: "feat: untouched", Closes: []int{3400}}}
	incident(m, "a", "by issue", &about{Issue: 3400})
	incident(m, "b", "by session", &about{Session: "spec3317-owner"})
	incident(m, "c", "by tab", &about{Tab: "w:t3"})
	incident(m, "d", "about nothing", nil)
	incident(m, "e", "about an issue elsewhere", &about{Issue: 9999})
	m.watch.problems["f"] = &problem{Since: m.now(), Text: "not an incident yet", Told: 1, About: &about{Issue: 3400}}
	m.ovRebuild()

	for _, want := range []struct{ line, text string }{
		{"#3400", "by issue"}, {"#3317", "by session"}, {"#2969", "by tab"}, {"about nothing", "about nothing"}, {"about an issue elsewhere", "about an issue elsewhere"},
	} {
		if got := squeezed(t, m, want.line); !strings.Contains(got, "!") {
			t.Errorf("line %q has no !: %q", want.line, got)
		}
		if got := aboutText(t, m, want.line); !strings.Contains(got, "incident: "+want.text) {
			t.Errorf("i of %q = %q", want.line, got)
		}
	}
	board := strings.Join(boardText(m), "\n")
	if strings.Contains(screenText(m), "Incidents") || strings.Contains(board, "not an incident yet") {
		t.Errorf("screen = %s", screenText(m))
	}
	if head := boardText(m)[0]; !strings.Contains(head, "· ! 5") {
		t.Errorf("heading = %q", head)
	}
	if got := squeezed(t, m, "#2969"); !strings.HasPrefix(got, "▶1! ") {
		t.Errorf("a line with both = %q", got)
	}
	red := boardRowOf(t, m, "#3400").lines[0]
	if !strings.Contains(red, errSt.Render("!")) {
		t.Errorf("! is not red: %q", red)
	}
	m.cur = slices.IndexFunc(m.rows, func(r ovRow) bool { return r.key == boardRowOf(t, m, "#2969").key })
	if got := strings.Join(m.lines(158, 100), "\n"); !strings.Contains(got, errSt.Render("!")) {
		t.Errorf("the selected line lost its red !:\n%s", got)
	}
}

func TestAnIncidentByPRAndOnASpecsLine(t *testing.T) {
	m := marksBoard(t)
	m.Forge = fakeBoard{issues: []forge.Issue{
		{Number: 10, Title: "The spec", Priority: "Low", Open: true, Subs: []int{11}, Total: 1},
		{Number: 11, Title: "A ticket", Parent: 10, Open: true},
		{Number: 20, Title: "Has a PR", Priority: "Low", Open: true},
	}}
	drive(t, m, m.ovLoad(true, true))
	m.ov.prs = []gh.OpenPR{{Number: 88, Title: "feat: x", Closes: []int{20}}}
	incident(m, "a", "on a ticket", &about{Issue: 11})
	incident(m, "b", "by PR", &about{PR: 88})
	m.ovRebuild()
	if got := aboutText(t, m, "#10"); !strings.Contains(got, "incident: on a ticket") || !strings.HasPrefix(squeezed(t, m, "#10"), "! ") {
		t.Errorf("spec line %q, i = %q", squeezed(t, m, "#10"), got)
	}
	if got := aboutText(t, m, "#20"); !strings.Contains(got, "incident: by PR") {
		t.Errorf("PR line i = %q", got)
	}
}

func TestSessionLogsThatCannotBeReadAreALine(t *testing.T) {
	m := marksBoard(t)
	m.watch.noLogs = map[string]string{"Remote": "ssh refused", "": "no home"}
	m.ovRebuild()
	for _, want := range []string{"session logs on Remote: ssh refused", "session logs on this machine: no home"} {
		if got := squeezed(t, m, want); !strings.HasPrefix(got, "! ") {
			t.Errorf("line = %q", got)
		}
	}
}

func TestATabWithoutAnOwnerHasTheMarkAndKeepsItsState(t *testing.T) {
	m, _, _, _ := watchModel(t)
	m.ovRebuild()
	got := squeezed(t, m, "grill wizard-sessions")
	if !strings.HasPrefix(got, "! ") || !strings.Contains(got, "[5] "+agentGlyph("idle").mark) {
		t.Errorf("line = %q", got)
	}
	if i := aboutText(t, m, "grill wizard-sessions"); !strings.Contains(i, "unaccounted: no owner") {
		t.Errorf("i = %q", i)
	}
}

func TestDesignerSeesALineWithAProblem(t *testing.T) {
	m := marksBoard(t)
	m.ov.role = "designer"
	incident(m, "a", "by session", &about{Session: "spec3317-owner"})
	incident(m, "b", "about nothing", nil)
	incident(m, "c", "by issue", &about{Issue: 3400})
	m.ovRebuild()
	for _, want := range []string{"#3317", "about nothing", "#3400"} {
		if got := squeezed(t, m, want); !strings.Contains(got, "!") {
			t.Errorf("line %q = %q", want, got)
		}
	}
}

func TestOldCodeIsMarkedAtTheSession(t *testing.T) {
	m := marksBoard(t)
	session(t, "1", "spec3317-owner", "old", "", `["a subagent runs"]`)
	session(t, "2", "grill-search", "old", "", `[]`)
	session(t, "3", "other-repo", "old", "", `[]`)
	session(t, "4", "herr-nilsson-r", "old", "", `[]`)
	writeState(t, "rollout.json", `{"version":"abcdef012345","phase":"failed","error":"grill-search: it did not come back","sessions":{"grill-search":{"pane":"w1:2","status":"failed","error":"it did not come back"}}}`)
	m.ov.rollout = loadRollout()
	m.ovRebuild()

	waits := boardRowOf(t, m, "#3317").lines[0]
	if !strings.Contains(waits, warnSt.Render("↻")) {
		t.Errorf("no yellow ↻: %q", waits)
	}
	if got := aboutText(t, m, "#3317"); !strings.Contains(got, "old code: spec3317-owner: a subagent runs") {
		t.Errorf("i = %q", got)
	}
	stopped := boardRowOf(t, m, "Search grilling").lines[0]
	if !strings.Contains(stopped, errSt.Render("↻")) || !strings.HasPrefix(squeezed(t, m, "Search grilling"), "! ") {
		t.Errorf("stopped line = %q", stopped)
	}
	if got := aboutText(t, m, "Search grilling"); !strings.Contains(got, "old code: grill-search: it did not come back") || !strings.Contains(got, "rollout: rollout of abcdef0 stopped") {
		t.Errorf("i = %q", got)
	}
	if head := boardText(m)[0]; !strings.Contains(head, "! 1 · ↻ 2") {
		t.Errorf("heading = %q", head)
	}
	if s := screenText(m); strings.Contains(s, "on old code") || strings.Contains(s, "other-repo") {
		t.Errorf("screen = %s", s)
	}
}

func TestOldCodeMatchesByPaneFirstAndOnlyHere(t *testing.T) {
	m := marksBoard(t)
	session(t, "1", "renamed", "old", "", `[]`) // pane w1:1
	m.ov.rollout = loadRollout()
	for i := range m.ov.tabs[""] {
		if m.ov.tabs[""][i].ID == "w:t2" {
			m.ov.tabs[""][i].Panes = []string{"w1:1"}
		}
	}
	m.ovRebuild()
	if got := squeezed(t, m, "#3317"); !strings.Contains(got, "↻") {
		t.Errorf("not matched by pane: %q", got)
	}
	doc := *m.ov.doc
	doc.Kids = slices.Clone(doc.Kids)
	doc.Kids[1].Machine = "Remote"
	m.ov.doc = &doc
	session(t, "1", "grill-search", "old", "", `[]`)
	m.ov.rollout = loadRollout()
	m.ovRebuild()
	if head := boardText(m)[0]; strings.Contains(head, "↻") && strings.Contains(squeezed(t, m, "Search grilling"), "↻") {
		t.Errorf("another machine's session is marked: %q", squeezed(t, m, "Search grilling"))
	}
}

func TestARolloutThatStoppedAtNoLineIsALine(t *testing.T) {
	for _, status := range []string{
		`{"version":"abcdef012345","phase":"ci-red","error":"CI is red"}`,
		`{"version":"abcdef012345","phase":"failed","error":"tingfinn: CI is red","sessions":{"tingfinn":{"pane":"w9:1","status":"failed","error":"CI is red"}}}`,
	} {
		m := marksBoard(t)
		writeState(t, "rollout.json", status)
		m.ov.rollout = loadRollout()
		m.ovRebuild()
		if got := squeezed(t, m, "rollout of abcdef0 stopped"); !strings.HasPrefix(got, "! ") || !strings.Contains(got, "CI is red") {
			t.Errorf("line = %q", got)
		}
	}
}

func TestAProblemKeepsWhatItIsAbout(t *testing.T) {
	m, _, _, now := watchModel(t)
	m.ov.decisions = filepath.Join(t.TempDir(), "decisions.json")
	drive(t, m, m.watchCmd())
	*now = now.Add(ownerGrace)
	drive(t, m, m.watchCmd())
	m.watch = watch{}
	m.loadWatch()
	p := m.watch.problems[tabKey("tab::w:t5", ownNone)]
	if p == nil || p.About == nil || p.About.Tab != "w:t5" || p.About.Session != "grill-ws" {
		t.Fatalf("problems = %+v, about = %+v", m.watch.problems, p)
	}
}

func TestAWatchFileFromBeforeKeepsItsIncidentsUnderNoIssue(t *testing.T) {
	m := marksBoard(t)
	m.ov.decisions = filepath.Join(t.TempDir(), "decisions.json")
	if err := os.WriteFile(m.watchPath(), []byte(`{"version":1,"problems":{"stuck:x":{"since":"2026-01-02T03:04:05Z","text":"stopped spec3317-owner","told":3}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	m.watch = watch{}
	m.ovRebuild()
	if got := squeezed(t, m, "stopped spec3317-owner"); !strings.HasPrefix(got, "! ") {
		t.Errorf("line = %q", got)
	}
	if got := squeezed(t, m, "#3317"); strings.Contains(got, "!") {
		t.Errorf("an incident about nothing is on a line: %q", got)
	}
}

func TestBothMarksFitEveryWidth(t *testing.T) {
	m := marksBoard(t)
	incident(m, "a", "by issue", &about{Issue: 2969})
	for _, w := range []int{60, 130, 200} {
		var line string
		for _, l := range section(m.ovRows(w, false), "Priority board") {
			if ansi.StringWidth(l) > w-1 {
				t.Errorf("w=%d: too wide: %q", w, l)
			}
			if strings.Contains(l, "#2969") {
				line = l
			}
		}
		if !strings.HasPrefix(line, "▶1! ") {
			t.Errorf("w=%d: line = %q", w, line)
		}
	}
}

func TestATicketsOldCodeAndASessionNamedTwiceShowOnce(t *testing.T) {
	m := marksBoard(t)
	m.Forge = fakeBoard{issues: []forge.Issue{
		{Number: 3000, Title: "The spec", Priority: "Low", Open: true, Subs: []int{3317}, Total: 1},
		{Number: 3317, Title: "A ticket", Parent: 3000, Open: true},
	}}
	drive(t, m, m.ovLoad(true, true))
	session(t, "1", "spec3317-owner", "old", "", `[]`)
	m.ov.rollout = loadRollout()
	m.ovRebuild()
	if got := squeezed(t, m, "#3000"); !strings.Contains(got, "↻") {
		t.Errorf("spec line = %q", got)
	}
}

func TestRedComesBeforeYellow(t *testing.T) {
	m := marksBoard(t)
	red := oldSession{agent: "a", stopped: "boom", name: "a", why: "waits"}
	yellow := oldSession{agent: "a", name: "a", why: "later"}
	for _, old := range [][]oldSession{{red, yellow}, {yellow, red}} {
		l := &boardLine{r: ovRow{agent: "a"}}
		m.ov.rollout = rollout{old: old}
		m.markLines(&boardData{}, []*boardLine{l}, nil)
		if l.restart.st.Render("x") != errSt.Render("x") {
			t.Errorf("%v: not red", old)
		}
		if got := l.marks[0][1] + l.marks[1][1]; !strings.Contains(got, "the rollout stopped here: boom") {
			t.Errorf("marks = %q", got)
		}
	}
}

func TestAnIncidentByAPRNoLineShows(t *testing.T) {
	m := marksBoard(t)
	m.ov.role = "designer"
	m.Forge = fakeBoard{issues: []forge.Issue{
		{Number: 10, Title: "The spec", Priority: "Low", Open: true, Subs: []int{11}, Total: 1},
		{Number: 11, Title: "A ticket", Parent: 10, Open: true},
	}}
	drive(t, m, m.ovLoad(true, true))
	m.ov.prs = []gh.OpenPR{{Number: 87, Title: "feat: w", Closes: []int{11}}, {Number: 88, Title: "feat: x", Closes: []int{11}}, {Number: 89, Title: "feat: y"}}
	incident(m, "a", "by PR", &about{PR: 88})
	incident(m, "b", "by a PR closing nothing", &about{PR: 89})
	m.ovRebuild()
	if got := aboutText(t, m, "#10"); !strings.Contains(got, "incident: by PR") {
		t.Errorf("spec line i = %q", got)
	}
	if got := squeezed(t, m, "by a PR closing nothing"); !strings.HasPrefix(got, "! ") {
		t.Errorf("line = %q", got)
	}
}
