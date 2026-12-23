package dash

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/muesli/termenv"
)

// boardModel is activityModel with a priority board: a High spec with
// sub-issues, an Urgent issue, a done one, one a PR closes, a custom level,
// one with no priority, and a closed root.
func boardModel(t *testing.T) *Model {
	t.Helper()
	m := activityModel(t)
	m.ov.prs[7].Closes = []int{4000} // #3301 chore: stray
	m.ov.board = []forge.Issue{
		{Number: 2481, Title: "Secrets spec", Priority: "High", Open: true, Subs: []int{3174, 3097, 3999}, Done: 5, Total: 12},
		{Number: 3174, Title: "Gitea node apply", Open: true, Parent: 2481},
		{Number: 3097, Title: "Fresh rw keys", Open: true, Parent: 2481, Subs: []int{2970}},
		{Number: 2970, Title: "OS key rotation", Open: true, Parent: 3097},
		{Number: 3999, Title: "Untouched sub", Open: true, Parent: 2481},
		{Number: 3117, Title: "Keycloak admin apply", Priority: "Urgent", Open: true},
		{Number: 3068, Title: "Sops key", Priority: "Medium", Open: true},
		{Number: 4000, Title: "Stray fix", Priority: "Low", Open: true},
		{Number: 4100, Title: "Odd level", Priority: "Someday", Open: true},
		{Number: 4200, Title: "Unsorted", Open: true},
		{Number: 5000, Title: "Closed root", Priority: "Urgent"},
	}
	return m
}

// The screen is board-centric: per Priority level, top first, custom levels
// after Low, then unset, each open top-level issue on one line with its
// progress as done/total, its session and its PR's icon; what it waits on is
// in i. A spec's sub-issues with a session, PR or wait nest under it, the rest only
// count in its progress. Off board keeps what maps to no board issue.
func TestPriorityBoard(t *testing.T) {
	m := boardModel(t)
	rows := m.ovRows(130, false)
	got := section(rows, "Priority board")
	want := []string{
		"Priority board                done  session  PR",
		"Urgent · 1",
		"  #3117 Keycloak admin apply        [4] ○    ✘",
		"High · 1",
		"  #2481 Secrets spec          5/12  [1] !    ⏸",
		"  ├─ #3174 Gitea node apply         [3] ●    ◌",
		"  └─ #3097 rw keys                           ✘",
		"Medium · 1",
		"  #3068 Sops key                    [2] ✓",
		"Low · 1",
		"  #4000 Stray fix                            ✓",
		"Someday · 1",
		"  #4100 Odd level",
		"No priority · 1",
		"  #4200 Unsorted",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("board =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	off := section(rows, "Off board")
	wantOff := []string{
		"Off board · 2            PR  tab",
		"! grill wizard-sessions  —  [5]     unaccounted: no owner",
		"? Search                 —  no tab  grill-search · spec: Search",
	}
	if strings.Join(off, "\n") != strings.Join(wantOff, "\n") {
		t.Errorf("off board =\n%s\nwant\n%s", strings.Join(off, "\n"), strings.Join(wantOff, "\n"))
	}

	// Each line acts on its issue, its session's tab and its PR.
	br := sectionRows(rows, "Priority board")
	if r := br[2]; r.issue != 3174 || r.tab == nil || r.tab.ID != "w:t3" || r.pr != 3210 || r.agent != "spec3174-owner" {
		t.Errorf("#3174 row = %+v", r)
	}
	if r := br[3]; r.issue != 3097 || r.tab != nil || r.pr != 3098 {
		t.Errorf("#3097 row = %+v", r)
	}
	if r := br[len(br)-1]; r.issue != 4200 || r.pr != 0 {
		t.Errorf("last row = %+v", r)
	}

	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	br = sectionRows(m.ovRows(130, false), "Priority board")
	l := br[1].lines[0]
	purple := lipgloss.NewStyle().Foreground(lipgloss.Color("#8957e5"))
	for _, part := range []string{titleSt.Render("#2481"), bold.Render("Secrets spec"), purple.Render("5/12"), dim.Render("├─ ")} {
		if !strings.Contains(br[1].lines[0]+br[2].lines[0], part) {
			t.Errorf("line %q lacks %q", l, part)
		}
	}
	lipgloss.SetColorProfile(old)
	for n, want := range map[int]string{2481: "unaccounted: no owner", 3097: "your window", 3068: "finished, close the tab"} {
		if got := iText(t, m, n); !strings.Contains(got, want) {
			t.Errorf("i on #%d lacks %q: %s", n, want, got)
		}
	}
}

// iText is what i shows on issue n's line, on one line.
func iText(t *testing.T, m *Model, n int) string {
	t.Helper()
	m.w, m.h = 200, 60
	m.ovRebuild()
	k := slices.IndexFunc(m.rows, func(r ovRow) bool { return r.key == "board:"+strconv.Itoa(n) })
	if k < 0 {
		t.Fatalf("no line for #%d", n)
	}
	m.cur = k
	key(t, m, "i")
	s := strings.Join(strings.Fields(strings.ReplaceAll(ansi.Strip(m.View()), "│", " ")), " ")
	key(t, m, "i")
	return s
}

// A waiting row marks its issue ▶ and i says what it asks; one a PR closes is
// found through the PR, and a sub-issue it names nests under its parent.
// A session's ticket ties it to a board issue even without a kid.
func TestPriorityBoardWaitingAndNesting(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Waiting = []nilsson.Waiting{
		{Tab: "you: ask", What: "merge it?", PR: 3301},
		{Tab: "you: ask", What: "#2970 rotate now?"},
	}
	m.ov.board[2].Done, m.ov.board[2].Total = 0, 1
	m.ov.board = append(m.ov.board, forge.Issue{Number: 2967, Title: "GH secrets", Priority: "Low", Open: true})
	got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n")
	for _, want := range []string{
		"▶ #4000 Stray fix",
		"  └─ #3097 rw keys", "0/1",
		"▶    └─ #2970 OS key rotation",
		"#2967 GH secrets",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("board lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "#3999") {
		t.Errorf("an untouched sub-issue is nested:\n%s", got)
	}
	for n, want := range map[int]string{4000: "with you: merge it?", 2970: "with you: rotate now?", 2967: "← #3097 merged"} {
		if got := iText(t, m, n); !strings.Contains(got, want) {
			t.Errorf("i on #%d lacks %q: %s", n, want, got)
		}
	}
}

// Two sessions on one issue show the first, and i lists both; a closed sub-issue with
// a session nests dimmed; a narrow pane cuts titles and keeps lines to the pane.
func TestPriorityBoardMoreSessionsClosedSubNarrow(t *testing.T) {
	m := boardModel(t)
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t6", Pos: 6, Label: "#3117 second look", Status: "working", Agents: []string{"x"}})
	m.ov.board[1].Open = false
	got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n")
	if !strings.Contains(got, "[4] ○    ✘") || strings.Contains(got, "+1") || !strings.Contains(got, "├─ #3174 Gitea node apply") {
		t.Errorf("board:\n%s", got)
	}
	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	for _, r := range sectionRows(m.ovRows(130, false), "Priority board") {
		if r.issue == 3174 && !strings.Contains(r.lines[0], dim.Render("#3174")) {
			t.Errorf("closed sub not dim: %q", r.lines[0])
		}
	}
	lipgloss.SetColorProfile(old)
	for _, l := range section(m.ovRows(60, false), "Priority board") {
		if ansi.StringWidth(l) > 59 {
			t.Errorf("line wider than the pane: %q", l)
		}
	}
	if got := iText(t, m, 3117); !strings.Contains(got, "spec3117-owner [4]") || !strings.Contains(got, "x [6]") {
		t.Errorf("i lacks a session: %s", got)
	}
}

// A session goes Off board when its issue gets no line: closed, or a
// sub-issue its parent does not list. A branch naming a drawn issue ties a
// session to it when nothing else does.
func TestPriorityBoardSessionMapping(t *testing.T) {
	m := boardModel(t)
	m.ov.board[5].Open = false                      // #3117 closed: its session goes Off board
	m.ov.board[0].Subs = []int{3097}                // #3174 no longer listed under #2481
	m.ov.doc.Kids[3].Branch = "spec/4100-odd-level" // grill-search, no tab, no issue
	rows := m.ovRows(130, false)
	off := strings.Join(section(rows, "Off board"), "\n")
	for _, want := range []string{"○ #3117 KC admin apply", "● #3174 Gitea apply"} {
		if !strings.Contains(off, want) {
			t.Errorf("off board lacks %q:\n%s", want, off)
		}
	}
	board := strings.Join(section(rows, "Priority board"), "\n")
	if !strings.Contains(board, "#4100 Odd level") || !strings.Contains(board, "no tab ?") || strings.Contains(board, "#3117") {
		t.Errorf("board:\n%s", board)
	}
	if got := branchNums("agent/3097-keys/12"); len(got) != 2 || got[0] != 3097 || got[1] != 12 {
		t.Errorf("branchNums = %v", got)
	}
}

// Sub-issues that loop back stop at the loop.
func TestPriorityBoardSubIssueLoop(t *testing.T) {
	m := activityModel(t)
	m.ov.board = []forge.Issue{
		{Number: 3174, Title: "A", Priority: "High", Open: true, Subs: []int{2}},
		{Number: 2, Title: "B", Open: true, Parent: 3174, Subs: []int{3174}},
	}
	got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n")
	if !strings.Contains(got, "└─ #2 B") || strings.Count(got, "#3174 A") != 1 {
		t.Errorf("board:\n%s", got)
	}
}

// The title column takes all the pane the done, session and PR columns leave:
// a long title is cut only there, one that fits is whole, and a narrow pane
// keeps the three cells.
func TestPriorityBoardTitleFillsThePane(t *testing.T) {
	m := boardModel(t)
	line := func(w int) string {
		t.Helper()
		for _, l := range section(m.ovRows(w, false), "Priority board") {
			if ansi.StringWidth(l) > w-1 {
				t.Errorf("w=%d: line wider than the pane: %q", w, l)
			}
			if strings.HasPrefix(l, "  #2481 ") {
				return l
			}
		}
		t.Fatalf("w=%d: no #2481 line", w)
		return ""
	}
	m.ov.board[0].Title = strings.Repeat("word ", 60)
	for _, w := range []int{60, 130, 200} {
		// The PR icon is one cell of its column's two, and the row keeps 2 free.
		if l := line(w); !strings.HasSuffix(l, "…  5/12  [1] !    ⏸") || ansi.StringWidth(l) != w-3 {
			t.Errorf("w=%d: line = %q (%d), want it cut before the cells and %d wide", w, l, ansi.StringWidth(l), w-3)
		}
	}
	whole := strings.Repeat("word ", 16) + "end"
	m.ov.board[0].Title = whole
	if l := line(130); !strings.Contains(l, "#2481 "+whole+"  5/12") {
		t.Errorf("a title that fits is cut: %q", l)
	}
}

// The session cell is the tab index in brackets, then the state mark in its
// colour, the marks aligned; no repository, workspace or machine. A session
// with no tab reads "no tab" before its mark.
func TestPriorityBoardSessionCell(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Repo = "o/jobbi-web"
	m.ov.doc.Kids[3].Branch = "spec/4100-odd-level" // grill-search, no tab
	m.ov.tabs[""][2].Pos = 12                       // #3174's tab
	m.ov.tabs["Remote"][0].Status = "idle"          // an unaccounted tab not done: red
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "you: ask", What: "#4000 merge it?"}}
	got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n")
	for _, want := range []string{" [4] ○", "[12] ●", " [1] !", "no tab ?", "▶ #4000"} {
		if !strings.Contains(got, want) {
			t.Errorf("board lacks %q:\n%s", want, got)
		}
	}
	for _, gone := range []string{"jobbi", "Remot"} {
		if strings.Contains(got, gone) {
			t.Errorf("board shows %q:\n%s", gone, got)
		}
	}
	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	var all []string
	for _, r := range sectionRows(m.ovRows(130, false), "Priority board") {
		all = append(all, r.lines[0])
	}
	for _, want := range []string{"[1] " + errSt.Render("!"), warnSt.Render("▶")} {
		if !strings.Contains(strings.Join(all, "\n"), want) {
			t.Errorf("board lacks %q:\n%q", want, all)
		}
	}
}

// i has what the line leaves out: every session with its tab and machine, and
// each thing a line waits on.
func TestPriorityBoardFullTextHasWhatTheLineDropped(t *testing.T) {
	m := boardModel(t)
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t6", Pos: 6, Label: "#3117 second look", Status: "working", Agents: []string{"x"}})
	m.ov.tabs[""][2].Status = "idle" // #3174's session, idle with no open PR
	m.ov.doc.Kids[1].PR = 0
	m.ov.prs = slices.DeleteFunc(m.ov.prs, func(p gh.OpenPR) bool { return p.Number == 3210 })
	m.ov.doc.Upcoming = append(m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 4200, Gate: "a slot", After: []nilsson.After{{Issue: 3117, On: "merge"}}})
	m.ov.board = append(m.ov.board, forge.Issue{Number: 2967, Title: "GH secrets", Priority: "Low", Open: true})
	withSlots(t, m, &fakeSlots{
		status: `{"spec":{"used":8,"total":8},"agent":{"used":12,"total":12}}`,
		order:  `{"order":[{"number":4200,"tickets":0,"reason":"High · unblocks 2"}]}`,
	})
	for _, c := range []struct {
		n    int
		want []string
	}{
		{2481, []string{"Remote [1]", "unaccounted: no owner"}},
		{3174, []string{"idle, not in Waiting on you"}},
		{3068, []string{"finished, close the tab"}},
		{3117, []string{"spec3117-owner [4]", "x [6]"}},
		{4200, []string{"a slot · after #3117", "no free agent slot (12/12) · High · unblocks 2"}},
		{2967, []string{"← #3097 merged"}},
	} {
		got := iText(t, m, c.n)
		for _, want := range c.want {
			if !strings.Contains(got, want) {
				t.Errorf("i on #%d lacks %q: %s", c.n, want, got)
			}
		}
	}
}

// The board says it is loading, that it failed, or that it is empty.
func TestPriorityBoardStates(t *testing.T) {
	m := activityModel(t)
	if got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n"); !strings.Contains(got, "loading…") {
		t.Errorf("loading:\n%s", got)
	}
	m.ov.boardErr = "gh: nope"
	if got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n"); !strings.Contains(got, "board: gh: nope") || strings.Contains(got, "loading") {
		t.Errorf("error:\n%s", got)
	}
	if got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n"); strings.Contains(got, "no open issues") {
		t.Errorf("a failed first read claims an empty board:\n%s", got)
	}
	m.ov.boardErr, m.ov.board = "", []forge.Issue{{Number: 1, Title: "done", Priority: "High"}}
	if got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n"); !strings.Contains(got, "no open issues on the board") {
		t.Errorf("empty:\n%s", got)
	}
}

// The snapshot carries the board and Off board too, then Current activity
// and Upcoming for herr-nilsson; herdr errors show once.
func TestPriorityBoardSnapshot(t *testing.T) {
	m := boardModel(t)
	m.ov.herdrErr = map[string]string{"Remote": "unreachable"}
	all := screenLines(m.ovRows(400, true))
	for _, want := range []string{"Priority board", "#2481 Secrets spec", "spec3117-owner [4] · #3205 CI ✗", "Off board ·", "grill wizard-sessions", "Current activity", "Upcoming ·", "Open PRs"} {
		if !strings.Contains(all, want) {
			t.Errorf("snapshot lacks %q:\n%s", want, all)
		}
	}
	if strings.Count(all, "Remote: unreachable") != 1 {
		t.Errorf("herdr error not once:\n%s", all)
	}
}

type fakeBoard struct {
	issues []forge.Issue
	err    error
}

func (f fakeBoard) PriorityBoard(context.Context) ([]forge.Issue, error) { return f.issues, f.err }

// The board comes through the Forge interface, so another forge can stand in;
// a failed read keeps the last board and shows why.
func TestPriorityBoardFromForge(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.Forge = fakeBoard{issues: []forge.Issue{{Number: 77, Title: "From another forge", Priority: "Low", Open: true}}}
	m.ov.slowAt = m.ov.slowAt.AddDate(-1, 0, 0)
	drive(t, m, m.ovLoad(false, true))
	if s := screenText(m); !strings.Contains(s, "#77 From another forge") {
		t.Errorf("board not from Forge:\n%s", s)
	}
	m.Forge = fakeBoard{err: errors.New("forge down")}
	drive(t, m, m.ovLoad(false, true))
	if s := screenText(m); !strings.Contains(s, "board: forge down") || !strings.Contains(s, "#77 From another forge") {
		t.Errorf("failed read:\n%s", s)
	}
}

// With the designer role the screen's Priority board keeps only the issues
// labelled design (any case): a design sub-issue under a parent without the
// label stands as its own root, and Off board is left out. The snapshot,
// herr-nilsson's view, keeps the whole board.
func TestPriorityBoardDesignerSeesDesignOnly(t *testing.T) {
	m := boardModel(t)
	for i := range m.ov.board {
		switch m.ov.board[i].Number {
		case 3174, 4100:
			m.ov.board[i].Labels = []string{"design"}
		case 3068:
			m.ov.board[i].Labels = []string{"bug", "Design"}
		}
	}
	m.ov.role = "designer"
	rows := m.ovRows(130, false)
	got := strings.Join(section(rows, "Priority board"), "\n")
	if !strings.HasPrefix(got, "Priority board · design only") {
		t.Errorf("heading does not say the board is filtered:\n%s", got)
	}
	for _, want := range []string{"#3174 Gitea node apply", "#3068 Sops key", "#4100 Odd level"} {
		if !strings.Contains(got, want) {
			t.Errorf("design board lacks %q:\n%s", want, got)
		}
	}
	for _, gone := range []string{"#2481", "#3117", "#4000", "#4200", "#3097"} {
		if strings.Contains(got, gone) {
			t.Errorf("design board shows %s:\n%s", gone, got)
		}
	}
	if off := section(rows, "Off board"); len(off) != 0 {
		t.Errorf("designer sees Off board:\n%s", strings.Join(off, "\n"))
	}
	snap := strings.Join(section(m.ovRows(130, true), "Priority board"), "\n")
	if strings.Contains(snap, "design only") || !strings.Contains(snap, "#2481") || len(section(m.ovRows(130, true), "Off board")) == 0 {
		t.Errorf("snapshot board is filtered:\n%s", snap)
	}
	for i := range m.ov.board {
		m.ov.board[i].Labels = nil
	}
	if got := section(m.ovRows(130, false), "Priority board"); len(got) != 2 || got[1] != "no open design issues on the board" {
		t.Errorf("design board with no design issues =\n%s", strings.Join(got, "\n"))
	}
	m.ov.board, m.ov.boardErr = nil, "no project linked"
	if got := section(m.ovRows(130, false), "Priority board"); len(got) != 2 || got[1] != "board: no project linked" {
		t.Errorf("design board never read =\n%s", strings.Join(got, "\n"))
	}
	m.ov.boardErr = ""
	if got := section(m.ovRows(130, false), "Priority board"); len(got) != 2 || got[1] != "loading…" {
		t.Errorf("design board loading =\n%s", strings.Join(got, "\n"))
	}
	m.ov.board = boardModel(t).ov.board
	m.ov.role = "developer"
	if got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n"); strings.Contains(got, "design only") || !strings.Contains(got, "#2481") {
		t.Errorf("developer board is filtered:\n%s", got)
	}
}

// The role is Pibbi's sticky role, read from role-state.json in the agent
// directory on each file check.
func TestDashReadsStickyRole(t *testing.T) {
	m, _, _ := overviewTest(t)
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	m.ovFiles(false)
	if m.ov.role != "" {
		t.Errorf("role without a file = %q", m.ov.role)
	}
	if err := os.WriteFile(filepath.Join(dir, "role-state.json"), []byte(`{"role":"designer"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if !m.ovFiles(false) || m.ov.role != "designer" {
		t.Errorf("role = %q, want designer and a changed board", m.ov.role)
	}
}

// The PR column is one icon, one cell wide, that tells the states apart; a PR
// with no known CI state never looks passed, and one that is not open shows "?".
func TestPriorityBoardPRIcons(t *testing.T) {
	m := boardModel(t)
	cases := []struct {
		pr   gh.OpenPR
		icon string
	}{
		{gh.OpenPR{IsDraft: true, ChecksState: "pass"}, "◌"},
		{gh.OpenPR{ChecksState: "pending"}, "◐"},
		{gh.OpenPR{ChecksState: "pass"}, "✓"},
		{gh.OpenPR{ChecksState: "fail"}, "✘"},
		{gh.OpenPR{}, "·"},
		{gh.OpenPR{MergeState: "DIRTY"}, "✘"},
		{gh.OpenPR{OpenThreads: 1}, "✎"},
		{gh.OpenPR{ChecksState: "pass", Labels: []string{gh.NeedsHuman}}, "⏸"},
		{gh.OpenPR{ChecksState: "pass", AutoMerge: true}, "⇶"},
		{gh.OpenPR{ChecksState: "pass", MergeState: "BEHIND"}, "↓"},
	}
	m.ov.board, m.ov.prs = nil, nil
	for i, c := range cases {
		n := 6000 + i
		m.ov.board = append(m.ov.board, forge.Issue{Number: n, Title: "t", Priority: "High", Open: true})
		p := c.pr
		p.Number, p.Closes = 7000+i, []int{n}
		m.ov.prs = append(m.ov.prs, p)
	}
	m.ov.board = append(m.ov.board, forge.Issue{Number: 6100, Title: "t", Priority: "High", Open: true})
	m.ov.doc.Waiting = []nilsson.Waiting{{Issue: 6100, PR: 999, What: "look", Tab: "you: look"}}
	got := section(m.ovRows(130, false), "Priority board")
	for i, c := range append(cases, struct {
		pr   gh.OpenPR
		icon string
	}{icon: "?"}) {
		ref := "#" + strconv.Itoa(6000+i)
		if i == len(cases) {
			ref = "#6100"
		}
		k := slices.IndexFunc(got, func(l string) bool { return strings.Contains(l, ref+" ") })
		if k < 0 {
			t.Fatalf("no line for %s:\n%s", ref, strings.Join(got, "\n"))
		}
		cell := strings.Fields(strings.SplitN(got[k], ref+" t", 2)[1])
		if len(cell) == 0 || cell[0] != c.icon || ansi.StringWidth(c.icon) != 1 {
			t.Errorf("%s PR cell = %q, want %q", ref, got[k], c.icon)
		}
	}
}

// i on a board line shows what its narrow cells leave out: the issue, each
// session's name (a tab without an agent: its ticket and title) and tab, and
// the PR's number and state.
func TestPriorityBoardFullText(t *testing.T) {
	m := boardModel(t)
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t6", Pos: 6, Label: "#3117 second look", Status: "working", Agents: []string{"x"}},
		nilsson.Tab{ID: "w:t7", Pos: 7, Label: "#3117 by hand", Status: "working"})
	m.w, m.h = 90, 40
	m.ovRebuild()
	selectRow(t, m, "#3117")
	key(t, m, "i")
	s := strings.Join(strings.Fields(strings.ReplaceAll(ansi.Strip(m.View()), "│", " ")), " ")
	for _, want := range []string{"Priority board", "#3117 Keycloak admin apply", "spec3117-owner [4]", "x [6]", "#3117 by hand [7]", "#3205 CI ✗"} {
		if !strings.Contains(s, want) {
			t.Errorf("full text lacks %q:\n%s", want, ansi.Strip(m.View()))
		}
	}
	key(t, m, "i")
	if m.modal != nil {
		t.Error("a key did not close the full text")
	}
}

// The board line shows an issue's upcoming short; i and M give its full title.
func TestPriorityBoardFullTextKeepsTheIssueTitle(t *testing.T) {
	m := boardModel(t)
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	hn := claimBox(t, "herr-nilsson-r")
	m.w, m.h = 90, 40
	m.ovRebuild()
	selectRow(t, m, "#3097 rw keys")
	key(t, m, "i")
	if s := ansi.Strip(m.View()); !strings.Contains(s, "#3097 Fresh rw keys") {
		t.Errorf("full text lacks the title:\n%s", s)
	}
	key(t, m, "i")
	key(t, m, "M")
	key(t, m, "why?")
	key(t, m, "ctrl+s")
	if got := inbox(t, hn); !strings.Contains(got, "#3097 Fresh rw keys") {
		t.Errorf("M lacks the title: %q", got)
	}
}

// boardLineOf is issue n's line on m's Priority board.
func boardLineOf(t *testing.T, m *Model, n int) string {
	t.Helper()
	for _, r := range sectionRows(m.ovRows(400, false), "Priority board") {
		if r.issue == n {
			return ansi.Strip(r.lines[0])
		}
	}
	t.Fatalf("no line for #%d", n)
	return ""
}

// A spec whose tickets are all landed on its branch and all still open counts
// them as done and says what is left of its PR.
func TestPriorityBoardAllLandedSaysWhatIsLeft(t *testing.T) {
	for _, c := range []struct {
		pr   gh.OpenPR
		left string
	}{
		{gh.OpenPR{IsDraft: true, ChecksState: "pass"}, "left: review, CI, merge"},
		{gh.OpenPR{ReviewDecision: "CHANGES_REQUESTED", ChecksState: "pass"}, "left: review, merge"},
		{gh.OpenPR{OpenThreads: 1, ChecksState: "pass"}, "left: review, merge"},
		{gh.OpenPR{ReviewDecision: "REVIEW_REQUIRED", ChecksState: "pass"}, "left: review, merge"},
		{gh.OpenPR{ReviewDecision: "REVIEW_REQUIRED", ChecksState: "pending"}, "left: review, CI, merge"},
		{gh.OpenPR{ReviewDecision: "APPROVED", ChecksState: "pass"}, "left: merge"},
		{gh.OpenPR{ChecksState: "pending"}, "left: CI, merge"},
		{gh.OpenPR{ChecksState: "fail"}, "left: CI, merge"},
		{gh.OpenPR{}, "left: CI, merge"},
		{gh.OpenPR{ChecksState: "pass"}, "left: merge"},
	} {
		m := boardModel(t)
		m.ov.board[0].Done, m.ov.board[0].Total = 0, 3
		m.ov.doc.Upcoming = append(m.ov.doc.Upcoming, nilsson.Upcoming{Issue: 2481, WaitsFor: "a key"})
		p := c.pr
		p.Number, p.HeadRefName, p.Landed = 9000, "spec/2481-secrets", []int{3174, 3097, 3999}
		m.ov.prs = append(m.ov.prs, p)
		got := iText(t, m, 2481)
		if !strings.Contains(boardLineOf(t, m, 2481), "3/3") || !strings.Contains(got, c.left+" · ← a key") {
			t.Errorf("%+v: i = %q, want 3/3 on the line and %q before what is upcoming", c.pr, got, c.left)
		}
	}
}

// Only the spec PR's ticked open sub-issues add to the closed ones.
func TestPriorityBoardCountsLandedTickets(t *testing.T) {
	for _, c := range []struct {
		name, head, want string
		closed           bool // #3174
		landed           []int
	}{
		{name: "part landed", head: "spec/2481-secrets", landed: []int{3174}, want: "1/3"},
		{name: "closed and ticked", head: "spec/2481-secrets", closed: true, landed: []int{3174, 3097}, want: "2/3"},
		{name: "not a sub-issue", head: "spec/2481-secrets", landed: []int{3117, 2970}, want: "0/3"},
		{name: "unrelated PR", head: "agent/2481-secrets", landed: []int{3174, 3097, 3999}, want: "0/3"},
	} {
		m := boardModel(t)
		m.ov.board[0].Done, m.ov.board[0].Total = 0, 3
		if c.closed {
			m.ov.board[0].Done, m.ov.board[1].Open = 1, false
		}
		m.ov.prs = append(m.ov.prs, gh.OpenPR{Number: 9000, HeadRefName: c.head, Landed: c.landed})
		got := iText(t, m, 2481)
		if !strings.Contains(boardLineOf(t, m, 2481), c.want) || !strings.Contains(got, "done "+c.want) || strings.Contains(got, "left:") {
			t.Errorf("%s: i = %q, want %s and nothing left", c.name, got, c.want)
		}
	}
}

// A lone issue has no tickets, so its spec PR says nothing is left.
func TestPriorityBoardLoneIssueWithSpecPR(t *testing.T) {
	m := activityModel(t)
	m.ov.board = []forge.Issue{{Number: 49, Title: "Lone", Open: true}}
	m.ov.prs = append(m.ov.prs, gh.OpenPR{Number: 9000, HeadRefName: "spec/49-x"})
	if got := iText(t, m, 49); !strings.Contains(got, "#49 Lone") || strings.Contains(got, "left:") || strings.Contains(got, "0/0") {
		t.Errorf("i = %q, want no count and nothing left", got)
	}
}

// A ticked ticket the forge already counts as done, but the board does not
// show as closed, never takes done past total.
func TestPriorityBoardDoneNeverExceedsTotal(t *testing.T) {
	m := boardModel(t)
	m.ov.board[0].Done, m.ov.board[0].Total = 3, 3
	m.ov.prs = append(m.ov.prs, gh.OpenPR{Number: 9000, HeadRefName: "spec/2481-secrets", Landed: []int{3174}})
	if got := iText(t, m, 2481); !strings.Contains(got, "done 3/3") || !strings.Contains(got, "left:") {
		t.Errorf("i = %q, want 3/3 and what is left", got)
	}
}

// Spec 49's PR is not spec 496's, nor the reverse.
func TestPriorityBoardSpecPRByWholeNumber(t *testing.T) {
	for _, c := range []struct{ spec, other int }{{49, 496}, {496, 49}} {
		m := activityModel(t)
		m.ov.board = []forge.Issue{
			{Number: 49, Title: "Short", Open: true, Subs: []int{1}, Total: 1},
			{Number: 496, Title: "Long", Open: true, Subs: []int{2}, Total: 1},
			{Number: 1, Title: "a", Open: true, Parent: 49},
			{Number: 2, Title: "b", Open: true, Parent: 496},
		}
		m.ov.prs = append(m.ov.prs, gh.OpenPR{Number: 9000, HeadRefName: "spec/" + strconv.Itoa(c.spec) + "-x", Landed: []int{1, 2}})
		if got := boardLineOf(t, m, c.spec); !strings.Contains(got, "1/1") {
			t.Errorf("own spec #%d: %q", c.spec, got)
		}
		if got := iText(t, m, c.other); !strings.Contains(got, "done 0/1") || strings.Contains(got, "left:") {
			t.Errorf("#%d takes #%d's PR: %q", c.other, c.spec, got)
		}
	}
}

// The designer's filtered board counts landed tickets without the design label.
func TestPriorityBoardDesignerCountsLandedTickets(t *testing.T) {
	m := boardModel(t)
	m.ov.role = "designer"
	m.ov.board[0].Done, m.ov.board[0].Total, m.ov.board[0].Labels = 0, 3, []string{"design"}
	m.ov.prs = append(m.ov.prs, gh.OpenPR{Number: 9000, HeadRefName: "spec/2481-secrets", Landed: []int{3174}})
	if got := boardLineOf(t, m, 2481); !strings.Contains(got, "1/3") {
		t.Errorf("line = %q", got)
	}
}

// The snapshot, herr-nilsson's view, keeps the capped title, the session cell
// with its workspace or machine and the last column after it.
func TestPriorityBoardSnapshotSessionAndLastColumn(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Repo = "o/jobbi-web"
	m.ov.doc.Kids[3].Branch = "spec/4100-odd-level" // grill-search, no tab
	m.ov.tabs[""][2].Pos = 12                       // #3174's tab
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t6", Pos: 6, Label: "#3117 second look", Status: "working", Agents: []string{"x"}})
	m.ov.board[9].Title = strings.Repeat("word ", 30)
	withSlots(t, m, &fakeSlots{status: statusJSON, order: `{"order":[{"number":3117,"reason":"REASON"}]}`})
	got := strings.Join(section(m.ovRows(snapshotWidth, true), "Priority board"), "\n")
	want := strings.Join([]string{
		"Priority board                                   done  session     PR",
		"Urgent · 1",
		"1   #3117 Keycloak admin apply                         ○  4 jobbi  ✘   spec3117-owner [4] · x [6] · #3205 CI ✗ · REASON",
		"High · 1",
		"    #2481 Secrets spec                           5/12  !  1 Remot  ⏸   spec #2481 drafts PR #3090 Remote [1] · #3090 held for verify · unaccounted: no owner",
		"    ├─ #3174 Gitea node apply                          ● 12 jobbi  ◌   spec3174-owner [12] · #3210 draft",
		"    └─ #3097 rw keys                                               ✘   #3098 conflict · your window",
		"Medium · 1",
		"    #3068 Sops key                                     ✓  2 jobbi      spec3068-owner [2] · finished, close the tab",
		"Low · 1",
		"    #4000 Stray fix                                                ✓   #3301 CI ✓",
		"Someday · 1",
		"    #4100 Odd level                                    ? no tab        grill-search no tab",
		"No priority · 1",
		"    #4200 word word word word word word word w…",
	}, "\n")
	if got != want {
		t.Errorf("snapshot board =\n%s\nwant\n%s", got, want)
	}
}
