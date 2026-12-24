package dash

import (
	"fmt"
	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"slices"
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// activityModel is a board with herr-nilsson's own tab, tabs labelled the new
// way (#n short) and the old way (agent name), a done tab, a remote tab, a tab
// with no kid, a kid with no tab, and open PRs found by a kid's pr, branch,
// issue and the tab label, PRs only an Upcoming item names, and PRs
// nothing names.
func activityModel(t *testing.T) *Model {
	t.Helper()
	m := New(gh.New(&fakeRunner{empty: true}, "o/r"), "o/r", "", "")
	m.ov.doc = &nilsson.Doc{
		Repo: "o/r",
		Kids: []nilsson.Kid{
			{Name: "spec3174-owner", Tab: "#3174 Gitea apply", Branch: "feat/3174-gitea", Issue: 3174, Title: "Gitea node apply wizard: tofu apply", State: "working"},
			{Name: "spec3117-owner", Issue: 3117, Title: "KC admin apply, staging", State: "ready", PR: 3205},
			{Name: "spec3068-owner", Issue: 3068, Title: "Sops key", State: "done"},
			{Name: "grill-search", Role: "spec", Title: "Search", State: "grilling"},
		},
		Upcoming: []nilsson.Upcoming{
			{Issue: 3097, Short: "rw keys", Gate: "your window"},
			{Issue: 2970, Short: "OS key rotation", After: []nilsson.After{{Issue: 3097, On: "merge"}}},
			{Issue: 2967, Short: "GH secrets", What: "#2967 GH secrets", WaitsFor: "#3097 merged"},
		},
		Owners: map[int]string{3092: "herr-nilsson"},
	}
	m.ov.tabs = map[string][]nilsson.Tab{
		"": {
			{ID: "w:t1", Pos: 1, Label: "herr-nilsson-r", Status: "idle", Agents: []string{"herr-nilsson-r"}},
			{ID: "w:t2", Pos: 2, Label: "spec3068-owner", Status: "done", Agents: []string{"spec3068-owner"}},
			{ID: "w:t3", Pos: 3, Label: "#3174 Gitea apply", Status: "working", Agents: []string{"spec3174-owner"}},
			{ID: "w:t4", Pos: 4, Label: "spec3117-owner", Status: "idle", Agents: []string{"spec3117-owner"}},
			{ID: "w:t5", Pos: 5, Label: "grill wizard-sessions", Status: "idle", Agents: []string{"grill-ws"}},
		},
		"Remote": {{ID: "r:t1", Pos: 1, Label: "spec #2481 drafts PR #3090", Status: "done", Machine: "Remote"}},
	}
	m.ov.prs = []gh.OpenPR{
		{Number: 3052, Title: "feat(infra): tofu sets secrets (#2967)", Author: "dave", MergeState: "DIRTY"},
		{Number: 3090, Title: "feat: save drafts server-side (#2481)", Author: "dave", ChecksState: "pass", Labels: []string{"needs-human"}},
		{Number: 3092, Title: "fix: autocomplete errors (#2803)", Author: "dave", Labels: []string{"needs-human"}},
		{Number: 3098, Title: "feat(infra): fresh rw keys (#3097)", Author: "dave", MergeState: "DIRTY"},
		{Number: 3205, Title: "chore(infra): drop bootstrap admin", Author: "dave", ChecksState: "fail"},
		{Number: 3210, Title: "feat: gitea wizard", Author: "dave", HeadRefName: "feat/3174-gitea", IsDraft: true},
		{Number: 3300, Title: "chore: misc", Author: "bob", ChecksState: "pass", AutoMerge: true},
		{Number: 3301, Title: "chore: stray", Author: "carl", ChecksState: "pass"},
	}
	return m
}

// section is the rows of the section headed head, its heading first, as plain text.
func section(rows []ovRow, head string) []string {
	var out []string
	in := false
	for _, r := range rows {
		if r.head {
			if in {
				break
			}
			in = strings.HasPrefix(ansi.Strip(r.lines[0]), head)
		}
		if in && !strings.HasPrefix(r.key, "gap:") {
			for _, l := range r.lines {
				out = append(out, strings.TrimRight(ansi.Strip(l), " "))
			}
		}
	}
	return out
}

func sectionRows(rows []ovRow, head string) []ovRow {
	var out []ovRow
	in := false
	for _, r := range rows {
		if r.head {
			if in {
				break
			}
			in = strings.HasPrefix(ansi.Strip(r.lines[0]), head)
			continue
		}
		if in && r.sel {
			out = append(out, r)
		}
	}
	return out
}

// With no issue on the priority board, every session is under No issue: one
// line a tab, never wrapped, its ticket and short title, then the session and
// PR columns; herr-nilsson's own tab left out. The snapshot keeps Upcoming,
// with each item's PR in a column; the screen has no Current activity,
// Upcoming, Open PRs, Off board or Plan ahead.
func TestCurrentActivity(t *testing.T) {
	m := activityModel(t)
	rows := m.ovRows(130, false)
	m.rows = rows
	wantBoard(t, m,
		"Priority board · ! 2 session PR",
		"loading…",
		"No issue · 9",
		"! grill wizard-sessions [5] ○",
		"! spec #2481 drafts PR #3090 [1] ✓ ⏸",
		"#3174 Gitea node apply wizard: tofu apply [3] ● ◌",
		"#3117 KC admin apply, staging [4] ○ ✘",
		"Search no tab ?",
		"◷ #3097 rw keys", // planned, with no line of their issue's
		"◷ #2970 OS key rotation",
		"◷ #2967 GH secrets",
		"#3068 Sops key [2] ✓",
	)

	got := section(m.ovRows(130, true), "Upcoming")
	want := []string{
		"Upcoming · 3              PR              ▶ with you  ○ planned/elsewhere  ◷ your slot",
		"◷ #3097 rw keys           #3098 conflict  your window",
		"└─ #2970 OS key rotation                  on merge",
		"· #2967 GH secrets        #3052 conflict  ← #3097 merged",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("upcoming =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	all := screenLines(rows)
	for _, gone := range []string{"Tabs", "Open PRs", "Plan ahead", "herr-nilsson-r", "Current activity", "Upcoming", "Off board"} {
		if strings.Contains(all, gone) {
			t.Errorf("board still shows %q:\n%s", gone, all)
		}
	}

	// Each line acts on its tab and its PR: enter focuses the tab, e and x act on the PR.
	act := sectionRows(rows, "Priority board")
	r := act[2]
	if r.tab == nil || r.tab.ID != "w:t3" || r.pr != 3210 || r.agent != "spec3174-owner" {
		t.Errorf("first row = %+v, want tab w:t3, PR 3210, agent spec3174-owner", r)
	}
	if full := fmt.Sprint(r.full); !strings.Contains(full, "Gitea node apply wizard: tofu apply") {
		t.Errorf("i lacks the session's task: %s", full)
	}
	if r := act[4]; r.agent != "grill-search" || r.tab != nil {
		t.Errorf("no-tab kid row = %+v", r)
	}

	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	act = sectionRows(m.ovRows(130, false), "Priority board")
	if l := act[2].lines[0]; !strings.Contains(l, bold.Render("#3174 Gitea node apply wizard: tofu apply")) {
		t.Errorf("working line not bold: %q", l)
	}
	if l := act[8].lines[0]; !strings.Contains(l, dim.Render("#3068 Sops key")) {
		t.Errorf("done line not dim: %q", l)
	}
}

// A narrow pane cuts a long title, so the columns still line up.
func TestCurrentActivityNarrow(t *testing.T) {
	m := activityModel(t)
	m.ov.doc.Kids[0].Title = ""
	m.ov.tabs[""][2].Label = "#3174 a short title far too long for its column, and then some"
	got := section(m.ovRows(60, false), "Priority board")
	for _, l := range got {
		if ansi.StringWidth(l) > 59 {
			t.Errorf("line wider than the pane: %q", l)
		}
	}
	if !slices.ContainsFunc(got, func(l string) bool {
		return strings.HasPrefix(strings.TrimLeft(l, " "), "#3174 a short title far") && strings.Contains(l, "…") && strings.HasSuffix(l, "[3] ●     ◌")
	}) {
		t.Errorf("long title not cut before the columns:\n%s", strings.Join(got, "\n"))
	}
}

// Before GitHub answers, a kid's PR shows as its number and the board says
// it is loading; with no tabs and no PRs there is no No issue.
func TestCurrentActivityLoadingAndEmpty(t *testing.T) {
	m := activityModel(t)
	m.ov.prs = nil
	m.rows = m.ovRows(130, false)
	wantLine(t, m, "#3117 KC admin apply, staging", "#3117 KC admin apply, staging [4] ○ ?")
	if got := strings.Join(boardText(m), "\n"); strings.Contains(got, "#3210") {
		t.Errorf("loading PRs:\n%s", got)
	}
	if got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n"); !strings.Contains(got, "loading…") {
		t.Errorf("board loading:\n%s", got)
	}
	m.ov.doc, m.ov.tabs, m.ov.prs, m.ov.board = nil, nil, []gh.OpenPR{}, []forge.Issue{}
	all := screenLines(m.ovRows(130, false))
	if strings.Contains(all, "Off board") || !strings.Contains(all, "no open issues on the board") {
		t.Errorf("empty:\n%s", all)
	}
}

func TestPRCell(t *testing.T) {
	ps := &prSet{queued: map[int]bool{5: true}}
	for _, c := range []struct {
		p    gh.OpenPR
		want string
	}{
		{gh.OpenPR{Number: 1, IsDraft: true, ChecksState: "fail"}, "#1 draft"},
		{gh.OpenPR{Number: 2, MergeState: "DIRTY"}, "#2 conflict"},
		{gh.OpenPR{Number: 3, ChecksState: "fail"}, "#3 CI ✗"},
		{gh.OpenPR{Number: 4, ReviewDecision: "CHANGES_REQUESTED"}, "#4 changes"},
		{gh.OpenPR{Number: 5, ChecksState: "pass"}, "#5 queued"},
		{gh.OpenPR{Number: 6, Labels: []string{"needs-human"}}, "#6 held for verify"},
		{gh.OpenPR{Number: 7, ChecksState: "pending"}, "#7 CI …"},
		{gh.OpenPR{Number: 8, MergeState: "BEHIND"}, "#8 behind"},
		{gh.OpenPR{Number: 9, ChecksState: "pass"}, "#9 CI ✓"},
		{gh.OpenPR{Number: 10}, "#10 ready"},
	} {
		ps.prs = []gh.OpenPR{c.p}
		if got, _ := ps.cell(c.p.Number); got != c.want {
			t.Errorf("cell(%+v) = %q, want %q", c.p, got, c.want)
		}
	}
	if got, _ := ps.cell(0); got != "—" {
		t.Errorf("no PR = %q", got)
	}
	if got, _ := ps.cell(77); got != "#77" {
		t.Errorf("a PR not open = %q", got)
	}
	var none *prSet
	if got, _ := none.cell(77); got != "#77" || none.forIssue(1) != 0 {
		t.Errorf("nil set = %q", got)
	}
}

// A PR is an issue's when its title names #issue or its branch holds the number.
func TestPRForIssue(t *testing.T) {
	ps := &prSet{prs: []gh.OpenPR{
		{Number: 10, Title: "fix: thing (#30970)", HeadRefName: "x"},
		{Number: 11, Title: "fix: other", HeadRefName: "agent/3097-keys"},
		{Number: 12, Title: "fix: (#3097)"},
	}}
	if got := ps.forIssue(3097); got != 11 {
		t.Errorf("forIssue(3097) = %d, want 11 (the branch)", got)
	}
	if got := ps.forIssue(30970); got != 10 {
		t.Errorf("forIssue(30970) = %d, want 10", got)
	}
	if got := ps.forIssue(309); got != 0 {
		t.Errorf("forIssue(309) = %d, want none", got)
	}
	small := &prSet{prs: []gh.OpenPR{{Number: 30, HeadRefName: "chore/node-18-upgrade"}, {Number: 31, HeadRefName: "18"}}}
	if got := small.forIssue(18); got != 31 {
		t.Errorf("forIssue(18) = %d, want 31, not a number inside a branch word", got)
	}
}

func screenLines(rows []ovRow) string {
	var s []string
	for _, r := range rows {
		for _, l := range r.lines {
			s = append(s, ansi.Strip(l))
		}
	}
	return strings.Join(s, "\n")
}

// A tab's PR: its kid's pr, its branch's PR, one naming its issue, else a PR
// the label names, directly or as the ticket it serves.
func TestTabPR(t *testing.T) {
	ps := &prSet{prs: []gh.OpenPR{
		{Number: 20, HeadRefName: "feat/7-x"},
		{Number: 21, Title: "fix: y (#8)"},
		{Number: 22, Title: "fix: z"},
	}}
	for _, c := range []struct {
		label string
		k     *nilsson.Kid
		want  int
	}{
		{"", &nilsson.Kid{PR: 99}, 99},
		{"", &nilsson.Kid{Branch: "feat/7-x"}, 20},
		{"", &nilsson.Kid{Issue: 8}, 21},
		{"review #22", nil, 22},
		{"#8 fix y", nil, 21},
		{"#404 nothing", nil, 0},
	} {
		if got := tabPR(ps, c.label, c.k); got != c.want {
			t.Errorf("tabPR(%q, %+v) = %d, want %d", c.label, c.k, got, c.want)
		}
	}
}

// A session's title falls back to its tab label, then its name.
func TestLabelTitleFallbacks(t *testing.T) {
	if _, got := labelTitle("my tab", &nilsson.Kid{Name: "k"}); got != "my tab" {
		t.Errorf("title = %q, want the label", got)
	}
	if refs, got := labelTitle("", &nilsson.Kid{Name: "k", Issue: 4}); refs != "#4" || got != "k" {
		t.Errorf("refs, title = %q, %q, want #4, k", refs, got)
	}
}

// herr-nilsson's tab is left out also when found by its agent; a tab-less
// session on another machine names it.
func TestCurrentActivitySelfAndMachine(t *testing.T) {
	m := activityModel(t)
	m.ov.tabs[""][0].Label = "renamed by pi"
	m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "far", Machine: "Remote", Title: "Far away work", State: "working"})
	got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n")
	if strings.Contains(got, "renamed by pi") {
		t.Errorf("herr-nilsson's own tab shown:\n%s", got)
	}
	m.rows = m.ovRows(130, false)
	if full := fmt.Sprint(boardRowOf(t, m, "Far away work").full); !strings.Contains(full, "no tab on Remote") {
		t.Errorf("tab-less remote session not placed: %s", full)
	}
}

// Upcoming's PR column takes a waiting row's pr.
func TestUpcomingWaitingPR(t *testing.T) {
	d := &nilsson.Doc{Waiting: []nilsson.Waiting{{What: "#61 sign off", PR: 77}}}
	if got := issuePR(d, &prSet{}, 61); got != 77 {
		t.Errorf("issuePR = %d, want the waiting row's 77", got)
	}
	d.Waiting[0] = nilsson.Waiting{Action: "Sign off", Issue: 61, PR: 77}
	if got := issuePR(d, &prSet{}, 61); got != 77 {
		t.Errorf("issuePR = %d by the row's issue, want 77", got)
	}
}

// The snapshot's Open PRs says when PRs failed, are loading or are none, and
// names no owner without a decisions file.
func TestSnapshotOpenPRStates(t *testing.T) {
	m := activityModel(t)
	for _, c := range []struct {
		err  string
		prs  []gh.OpenPR
		want string
	}{
		{"gh: boom", nil, "gh: boom"},
		{"", nil, "loading…"},
		{"", []gh.OpenPR{}, "no open PRs"},
	} {
		m.ov.prsErr, m.ov.prs = c.err, c.prs
		if got := strings.Join(section(m.ovRows(130, true), "Open PRs"), "\n"); !strings.Contains(got, c.want) {
			t.Errorf("Open PRs missing %q:\n%s", c.want, got)
		}
	}
	m.ov.prsErr, m.ov.prs, m.ov.doc = "", []gh.OpenPR{{Number: 5, Title: "t", Author: "a"}}, nil
	if got := strings.Join(section(m.ovRows(130, true), "Open PRs"), "\n"); !strings.Contains(got, "#5 t (a) · ready") || strings.Contains(got, "needs an owner") {
		t.Errorf("without a decisions file:\n%s", got)
	}
}

// The live board says when GitHub's PRs failed to load: in the Pull requests
// card and under the Priority board's heading.
func TestCurrentActivityPRError(t *testing.T) {
	m := activityModel(t)
	m.ov.prsErr = "gh: boom"
	if got := screenLines(m.ovRows(130, false)); strings.Count(got, "PRs: gh: boom") != 2 {
		t.Errorf("PR error not shown:\n%s", got)
	}
}

// A session's No issue line has its full title, cut only where the columns
// need it; the snapshot keeps the short one.
func TestANoIssueSessionLineHasTheFullTitle(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Kids = append(m.ov.doc.Kids,
		nilsson.Kid{Name: "spec9100-owner", Issue: 9100, Title: "#9100 Retro: an action for the user is not seen", State: "working"},
		nilsson.Kid{Name: "grill-wakes", Title: "Nothing wakes a session that waits", State: "working"})
	m.ov.tabs[""] = append(m.ov.tabs[""], nilsson.Tab{ID: "w:t91", Pos: 91, Label: "#9100 Retro: an action", Status: "idle", Agents: []string{"spec9100-owner"}})
	got := priorityText(m)
	for _, want := range []string{" #9100 Retro: an action for the user is not seen ", " Nothing wakes a session that waits "} {
		if !strings.Contains(got, want) {
			t.Errorf("the board lacks %q:\n%s", want, got)
		}
	}
	narrow := strings.Join(section(m.ovRows(40, false), "Priority board"), "\n")
	if l := linesWith(narrow, "#9100"); !strings.Contains(l, "…") {
		t.Errorf("not cut in a narrow pane: %q", l)
	}
	off := linesWith(strings.Join(section(m.ovRows(200, true), "Off board"), "\n"), "#9100")
	if l := strings.Join(strings.Fields(off), " "); !strings.Contains(l, "#9100 Retro: an action — [91]") {
		t.Errorf("snapshot: %q", l)
	}
}
