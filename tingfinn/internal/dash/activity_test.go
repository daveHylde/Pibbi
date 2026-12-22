package dash

import (
	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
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
// issue and the tab label, PRs only an Upcoming or plan item names, and PRs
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
		Plan: []nilsson.Plan{
			{Item: "Remove and rotate credentials in .env.local (#3207)"},
			{Item: "Gitea apply (#3174)"}, // its kid is on Current activity
			{Item: "Docs pass", ParallelWith: []string{"step 1"}},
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

// With no issue on the priority board, every session is Off board: one line
// a tab, never wrapped, its ticket and short title, then aligned PR, tab and
// detail columns; herr-nilsson's own tab left out, done tabs at the bottom,
// then the open PRs nothing else shows. The snapshot keeps Upcoming, with the
// plan steps not in its tree as roots and each item's PR in a column; the
// screen has no Current activity, Upcoming, Open PRs or Plan ahead.
func TestCurrentActivity(t *testing.T) {
	m := activityModel(t)
	rows := m.ovRows(130, false)
	got := section(rows, "Off board")
	want := []string{
		"Off board · 11                    PR                     tab",
		"● #3174 Gitea apply               #3210 draft            [3]         Gitea node apply wizard: tofu apply",
		"○ #3117 KC admin apply            #3205 CI ✗             [4]         KC admin apply, staging",
		"! grill wizard-sessions           —                      [5]         unaccounted: no owner",
		"? Search                          —                      no tab      grill-search · spec: Search",
		"✔ #3068 Sops key                  —                      [2]         finished, close the tab",
		"! spec #2481 drafts PR #3090      #3090 held for verify  Remote [1]  unaccounted: no owner",
		"! feat(infra): tofu sets secrets  #3052 conflict         —           dave · dangling: no owner",
		"· fix: autocomplete errors        #3092 held for verify  —           dave · owner herr-nilsson",
		"! feat(infra): fresh rw keys      #3098 conflict         —           dave · dangling: no owner",
		"· chore: misc                     #3300 queued           —           bob · owner merge train",
		"! chore: stray                    #3301 CI ✓             —           carl · dangling: no owner",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("current activity =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	got = section(m.ovRows(130, true), "Upcoming")
	want = []string{
		"Upcoming · 5                                         PR              ▶ with you  ○ planned/elsewhere  ◷ your slot",
		"○ #3207 Remove and rotate credentials in .env.local                  plan step 1",
		"○ Docs pass                                                          plan step 3 · parallel with step 1",
		"◷ #3097 rw keys                                      #3098 conflict  your window",
		"└─ #2970 OS key rotation                                             on merge",
		"· #2967 GH secrets                                   #3052 conflict  ← #3097 merged",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("upcoming =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	all := screenLines(rows)
	for _, gone := range []string{"Tabs", "Open PRs", "Plan ahead", "herr-nilsson-r", "Current activity", "Upcoming"} {
		if strings.Contains(all, gone) {
			t.Errorf("board still shows %q:\n%s", gone, all)
		}
	}
	if pb, off := strings.Index(all, "Priority board"), strings.Index(all, "Off board ·"); pb < 0 || off < pb {
		t.Errorf("Off board is not below the Priority board:\n%s", all)
	}

	// Each line acts on its tab and its PR: enter focuses the tab, e and x act on the PR.
	act := sectionRows(rows, "Off board")
	if r := act[0]; r.tab == nil || r.tab.ID != "w:t3" || r.pr != 3210 || r.agent != "spec3174-owner" {
		t.Errorf("first row = %+v, want tab w:t3, PR 3210, agent spec3174-owner", r)
	}
	if r := act[3]; r.agent != "grill-search" || r.tab != nil {
		t.Errorf("no-tab kid row = %+v", r)
	}
	if r := act[9]; r.pr != 3300 || !r.queued || r.tab != nil {
		t.Errorf("left-over PR row = %+v, want PR 3300 queued", r)
	}

	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	act = sectionRows(m.ovRows(130, false), "Off board")
	l := act[0].lines[0]
	for _, part := range []string{titleSt.Render("#3174"), bold.Render("Gitea apply"), dim.Render("Gitea node apply wizard: tofu apply")} {
		if !strings.Contains(l, part) {
			t.Errorf("line %q lacks %q", l, part)
		}
	}
	if l := act[4].lines[0]; !strings.HasPrefix(l, dim.Render("✔")) || strings.Contains(l, bold.Render("Sops key")) {
		t.Errorf("done row not dim: %q", l)
	}
}

// A narrow pane cuts a long title to its column, so the columns still line up.
func TestCurrentActivityNarrow(t *testing.T) {
	m := activityModel(t)
	m.ov.doc.Kids[0].Title = ""
	m.ov.tabs[""][2].Label = "#3174 a short title far too long for its column"
	got := section(m.ovRows(60, false), "Off board")
	for _, l := range got {
		if ansi.StringWidth(l) > 59 {
			t.Errorf("line wider than the pane: %q", l)
		}
	}
	if !strings.HasPrefix(got[1], "● #3174 a short title far to…  #3210 draft") {
		t.Errorf("long title not cut to its column: %q", got[1])
	}
}

// Before GitHub answers, a kid's PR shows as its number and the board says
// it is loading; with no tabs and no PRs there is no Off board.
func TestCurrentActivityLoadingAndEmpty(t *testing.T) {
	m := activityModel(t)
	m.ov.prs = nil
	got := strings.Join(section(m.ovRows(130, false), "Off board"), "\n")
	if !strings.Contains(got, "#3205  ") || strings.Contains(got, "#3210") {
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
	got := strings.Join(section(m.ovRows(130, false), "Off board"), "\n")
	if strings.Contains(got, "renamed by pi") {
		t.Errorf("herr-nilsson's own tab shown:\n%s", got)
	}
	if !strings.Contains(got, "no tab on Remote") {
		t.Errorf("tab-less remote session not placed:\n%s", got)
	}
}

// Upcoming's PR column takes a waiting row's pr; a plan step that leads with
// its ticket drops it from the prose.
func TestUpcomingWaitingPRAndPlanRef(t *testing.T) {
	d := &nilsson.Doc{Waiting: []nilsson.Waiting{{What: "#61 sign off", PR: 77}}}
	if got := issuePR(d, &prSet{}, 61); got != 77 {
		t.Errorf("issuePR = %d, want the waiting row's 77", got)
	}
	d.Waiting[0] = nilsson.Waiting{Action: "Sign off", Issue: 61, PR: 77}
	if got := issuePR(d, &prSet{}, 61); got != 77 {
		t.Errorf("issuePR = %d by the row's issue, want 77", got)
	}
	l := planRoot(0, nilsson.Plan{Item: "#62 Write the docs (#62)"}, 62)
	if l.refs != "#62" || l.title != "Write the docs" {
		t.Errorf("plan root = %q %q", l.refs, l.title)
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
	if got := strings.Join(section(m.ovRows(130, true), "Open PRs"), "\n"); !strings.Contains(got, "#5 t (a) · ready") || strings.Contains(got, "dangling") {
		t.Errorf("without a decisions file:\n%s", got)
	}
}

// The live board says when GitHub's PRs failed to load.
func TestCurrentActivityPRError(t *testing.T) {
	m := activityModel(t)
	m.ov.prsErr = "gh: boom"
	if got := strings.Join(section(m.ovRows(130, false), "Priority board"), "\n"); !strings.Contains(got, "PRs: gh: boom") {
		t.Errorf("PR error not shown:\n%s", got)
	}
}

// A plan whose every step a session works on and no upcoming item leaves no
// empty Upcoming heading.
func TestUpcomingEmptyWhenPlanIsWorked(t *testing.T) {
	m := activityModel(t)
	m.ov.doc.Upcoming = nil
	m.ov.doc.Plan = []nilsson.Plan{{Item: "Gitea apply (#3174)"}}
	if got := screenLines(m.ovRows(130, false)); strings.Contains(got, "Upcoming") {
		t.Errorf("empty Upcoming shown:\n%s", got)
	}
}
