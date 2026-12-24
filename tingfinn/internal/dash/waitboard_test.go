package dash

import (
	"os"
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// waitSessionsJSON has a session on a waiting item's issue, one tied to no
// issue and a finished one.
const waitSessionsJSON = `{"version":1,"repo":"o/r","kids":[
{"name":"spec3317-owner","tab":"[2] kid-a","issue":3317,"title":"Staging checks","state":"working"},
{"name":"grill-search","role":"spec","title":"Search grilling","state":"grilling"},
{"name":"old-owner","title":"Old work","state":"done"}]}`

// waitBoard is a project board for waitTestJSON's items: #2969 and #3317 are
// on it, #2379 is closed and #3286 is not on it.
var waitBoard = []forge.Issue{
	{Number: 2969, Title: "Production PG roles", Priority: "Urgent", Open: true},
	{Number: 3317, Title: "Close staging checks", Priority: "High", Open: true},
	{Number: 2379, Title: "David's decisions", Priority: "High"},
	{Number: 3400, Title: "Untouched", Priority: "Low", Open: true},
}

// boardWaitTest is waitTest at width w with waitBoard and waitSessionsJSON.
func boardWaitTest(t *testing.T, w int) (*Model, *waitTestHerdr) {
	t.Helper()
	m, h := waitTest(t, w, false)
	if err := os.WriteFile(m.ov.sessions, []byte(waitSessionsJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	m.Forge = fakeBoard{issues: waitBoard}
	m.ovFiles(true)
	m.ovRebuild()
	drive(t, m, m.ovLoad(true, true))
	return m, h
}

const waitSnapshotPin = `# tingfinn · o/r · herr-nilsson-r
merge mode: all

## Waiting on you
1. Run the database login wizard · urgency red · tab [3] wizard: #2969 prod PG roles · task #2969 · unblocks production release and everything that waits for it · from mail: spec2969-owner · in full: Run the wizard for the production database logins, about 10 minutes
2. Sign in to staging, one yes/no · urgency yellow · tab [2] kid-a · task #3317 · unblocks closing the staging checks
3. Answer 3 questions · urgency grey · tab ws2 [2] wizard:collect-david-s-decisi · task #2379
4. approve the privacy text and its legal basis, which is a long old entry that only has a what and must be cut on a narrow pane · urgency not set · tab [2] kid-a · task #3286
– Unknown urgency · NOT READY: it is herr-nilsson's own tab: the question opens in the tab of the session that owns the work · urgency not set · tab [1] herr-nilsson-r
– close #44? · NOT READY: it names no tab · urgency not set · tab no tab · task PR #44

## Priority board                session
Urgent · 1
▶ #2969 Production PG roles     3 r     wizard: #2969 prod PG roles [3] · with you: Run the database login wizard
High · 1
▶ #3317 Close staging checks  ? no tab  spec3317-owner no tab · with you: Sign in to staging, one yes/no
Low · 1
  #3400 Untouched

## Off board · 3      PR  tab
● kid-a            —  [2]
? Search grilling  —  no tab  grill-search · spec: Search grilling
? Old work         —  no tab  old-owner

## Current activity
● [2] kid-a · working
  [3] wizard: #2969 prod PG roles
? spec3317-owner (no tab) · #3317 Staging checks · working
? grill-search (no tab) · spec session · Search grilling · grilling
? old-owner (no tab) · Old work · done

## Open PRs
no open PRs

## Merge train
no merge train has run for this repo`

// The snapshot is herr-nilsson's: taking Waiting on you and Off board off the
// screen changes no byte of it.
func TestSnapshotKeepsWaitingAndOffBoard(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	m.ov.role = "designer"
	if got := m.Snapshot(); strings.TrimSpace(got) != strings.TrimSpace(waitSnapshotPin) {
		t.Errorf("snapshot =\n%s", got)
	}
}

// boardText is the screen's Priority board, its spacing squeezed.
func boardText(m *Model) []string {
	out := section(m.rows, "Priority board")
	for i := range out {
		out[i] = strings.Join(strings.Fields(out[i]), " ")
	}
	return out
}

// boardRowOf is the screen row whose line holds text.
func boardRowOf(t *testing.T, m *Model, text string) ovRow {
	t.Helper()
	for _, r := range sectionRows(m.rows, "Priority board") {
		if strings.Contains(strings.Join(strings.Fields(ansi.Strip(r.lines[0])), " "), text) {
			return r
		}
	}
	t.Fatalf("no line with %q:\n%s", text, screenText(m))
	return ovRow{}
}

// wantLine fails unless the board line with text reads want, spaces collapsed.
func wantLine(t *testing.T, m *Model, text, want string) {
	t.Helper()
	if got := strings.Join(strings.Fields(ansi.Strip(boardRowOf(t, m, text).lines[0])), " "); got != want {
		t.Errorf("line = %q, want %q", got, want)
	}
}

func wantBoard(t *testing.T, m *Model, want ...string) {
	t.Helper()
	if got := boardText(m); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("board =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// decide writes the decisions file and reads it and the tabs again.
func decide(t *testing.T, m *Model, waiting string) {
	t.Helper()
	if err := os.WriteFile(m.ov.decisions, []byte(`{"version":1,"repo":"o/r","waiting":[`+waiting+`]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	drive(t, m, m.ovLoad(true, true))
}

// What waits on the user is on the Priority board: ▶ and its number on its
// issue's line, in herr-nilsson's order; one not ready has no number; one whose
// issue has no line, or that has none, is under No issue with the sessions Off
// board had. Waiting on you and Off board are gone.
func TestBoardShowsWhatWaitsOnYou(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	wantBoard(t, m,
		"Priority board · ▶ 4 session",
		"No issue · 7",
		"▶3 #2379 Answer 3 questions [2]",
		"▶4 #3286 approve the privacy text and its legal basis, which is a long old entry that only has a what and must be cut on a narrow pane [2] ●",
		"▶ Unknown urgency [1] ○",
		"▶ close #44? no tab",
		"kid-a [2] ●",
		"Search grilling no tab ?",
		"Old work no tab ?",
		"Urgent · 1",
		"▶1 #2969 Production PG roles [3]",
		"High · 1",
		"▶2 #3317 Close staging checks [2] ●",
		"Low · 1",
		"#3400 Untouched",
	)
	s := screenText(m)
	for _, gone := range []string{"Waiting on you", "Off board", "nothing waits on you", "not ready:", "unranked"} {
		if strings.Contains(s, gone) {
			t.Errorf("screen still has %q:\n%s", gone, s)
		}
	}
	if all := screenLines(m.rows); strings.Index(all, "No issue") > strings.Index(all, "Urgent ·") {
		t.Errorf("No issue is not first:\n%s", all)
	}
	if r := boardRowOf(t, m, "#3317"); r.issue != 3317 || r.tab == nil || r.tab.ID != "w:t2" || r.wait == nil || r.wait.Action != "Sign in to staging, one yes/no" {
		t.Errorf("#3317 row = %+v", r)
	}
}

// The ▶ has its urgency's colour, none when that is not set, and is dim on an
// item not ready, which the selection keeps (a ready line's colours:
// TestReadyLinesAreYellow). A finished session is dimmed.
func TestBoardMarkColours(t *testing.T) {
	was := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.ANSI)
	defer lipgloss.SetColorProfile(was)
	m, _ := boardWaitTest(t, 160)
	for text, want := range map[string]string{
		"#2969": errSt.Render("▶1"), "#3317": warnSt.Render("▶2"), "#2379": greySt.Render("▶3"),
		"#3286": "▶4  ", "Unknown urgency": dim.Render("▶"), "Old work": dim.Render("Old work"),
	} {
		if l := boardRowOf(t, m, text).lines[0]; !strings.Contains(l, want) {
			t.Errorf("%s: %q lacks %q", text, l, want)
		}
	}
	if l := boardRowOf(t, m, "#3286").lines[0]; !strings.HasPrefix(l, "▶4") {
		t.Errorf("an unset urgency has a colour: %q", l)
	}
	selectRow(t, m, "Unknown urgency")
	if v := m.View(); !strings.Contains(v, dim.Render("▶")+"\x1b[7m") {
		t.Errorf("the selected row lost its dimmed mark:\n%q", v)
	}
}

// Further items on one issue nest under its line, before its sub-issues, each
// with its action as the title, its own tab and number; the issue stays under
// its Priority. What tingfinn found itself is numbered after herr-nilsson's.
func TestBoardNestsSeveralItemsOnOneIssue(t *testing.T) {
	m, h := boardWaitTest(t, 160)
	m.Forge = fakeBoard{issues: []forge.Issue{
		{Number: 3317, Title: "Close staging checks", Priority: "High", Open: true, Subs: []int{3318}},
		{Number: 3318, Title: "A sub-issue", Open: true, Parent: 3317},
	}}
	decide(t, m, `{"action":"later","issue":3317,"tab":"nowhere"},{"action":"Sign in","issue":3317,"tab":"[2] kid-a"},`+
		`{"action":"Approve","issue":3317,"tab":"notes"},{"action":"on the sub","issue":3318,"tab":"[2] kid-a"}`)
	wantBoard(t, m,
		"Priority board · ▶ 4 session",
		"No issue · 5",
		"▶4 run the wizard [3]",
		"kid-a [2] ●",
		"wizard: #2969 prod PG roles [3]",
		"Search grilling no tab ?",
		"Old work no tab ?",
		"High · 1",
		"▶1 #3317 Close staging checks [2] ●",
		"▶2 ├─ Approve [1]",
		"▶3 ├─ on the sub [2] ●",
		"▶ └─ later no tab",
	)
	key(t, m, "g")
	selectRow(t, m, "Approve")
	key(t, m, "enter")
	if !h.has("tab focus v:t1") {
		t.Errorf("enter did not focus the item's own tab: %v", h.calls)
	}
}

// Unread or unreadable, the project board takes no item off the screen: each is
// a No issue line, the error directly under the heading. The selection stays on
// its item when the board is read.
func TestBoardUnreadKeepsEveryItem(t *testing.T) {
	m, _ := waitTest(t, 160, false)
	for _, err := range []string{"", "no project linked"} {
		m.ov.board, m.ov.boardErr = nil, err
		m.ovRebuild()
		got := boardText(m)
		if got[0] != "Priority board · ▶ 4 session" || err != "" && got[1] != "board: "+err {
			t.Errorf("board error %q: %q", err, got[:2])
		}
		s := strings.Join(got, "\n")
		for _, want := range []string{"▶1 #2969 Run the database login wizard [3]", "▶2 #3317 Sign in", "▶3 #2379 Answer 3", "▶4 #3286", "▶ Unknown urgency", "▶ close #44?"} {
			if !strings.Contains(s, want) {
				t.Errorf("board error %q lacks %q:\n%s", err, want, s)
			}
		}
	}
	selectRow(t, m, "Sign in")
	m.ov.board, m.ov.boardErr = waitBoard, ""
	m.ovRebuild()
	if r, _ := m.selected(); r.issue != 3317 || r.wait == nil {
		t.Errorf("selection left its item: %+v", r)
	}
}

// Without anything waiting there is no count, and without a line under it no
// No issue group and no ▶ column.
func TestBoardWithNothingWaiting(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	m.herdr = nilsson.Herdr{Run: (&fakeHerdr{}).run}
	m.ov.tabs = nil
	if err := os.WriteFile(m.ov.sessions, []byte(`{"version":1,"repo":"o/r"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	decide(t, m, "")
	m.ov.tabs = nil
	m.ovRebuild()
	got := section(m.rows, "Priority board")
	if got[0] != "Priority board" || strings.Contains(strings.Join(got, "\n"), "No issue") || !slices.Contains(got, "#3400 Untouched") {
		t.Errorf("board =\n%s", strings.Join(got, "\n"))
	}
}

// In the designer role an issue with ▶ shows whatever its labels, and No issue
// keeps only its ▶ lines.
func TestBoardDesignerKeepsWhatWaits(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	m.ov.role = "designer"
	m.ovRebuild()
	s := strings.Join(boardText(m), "\n")
	for _, want := range []string{"design only · ▶ 4", "No issue · 4", "▶1 #2969 Production", "▶2 #3317"} {
		if !strings.Contains(strings.Replace(s, "Priority board · ▶ 4 · design only", "design only · ▶ 4", 1), want) {
			t.Errorf("designer's board lacks %q:\n%s", want, s)
		}
	}
	for _, gone := range []string{"#3400", "Search grilling", "kid-a ["} {
		if strings.Contains(s, gone) {
			t.Errorf("designer's board has %q:\n%s", gone, s)
		}
	}
}

// tab goes to ▶1, then to the next number and round, scrolling there.
func TestTabWalksTheNumbers(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	m.Update(tea.WindowSizeMsg{Width: 160, Height: 8})
	key(t, m, "G")
	for _, want := range []string{"▶1", "▶2", "▶3", "▶4", "▶1"} {
		key(t, m, "tab")
		r, _ := m.selected()
		if got := ansi.Strip(r.lines[0]); !strings.HasPrefix(got, want) {
			t.Fatalf("tab selected %q, want %s", got, want)
		}
		if v := ansi.Strip(m.View()); !strings.Contains(v, "│"+want) {
			t.Errorf("%s is out of view:\n%s", want, v)
		}
	}
	selectRow(t, m, "Unknown urgency")
	key(t, m, "tab")
	if r, _ := m.selected(); !strings.HasPrefix(ansi.Strip(r.lines[0]), "▶1") {
		t.Errorf("from a line without a number: %q", r.lines[0])
	}
}

// i gives the item in full and then the issue's own lines; M and w are about
// the item, and a message about it, or one sent earlier about its issue, shows
// under its line.
func TestBoardItemLineActsOnTheItem(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	selectRow(t, m, "Production PG")
	key(t, m, "i")
	s := strings.Join(strings.Fields(strings.ReplaceAll(screenText(m), "│", " ")), " ")
	at := -1
	for _, want := range []string{"action Run the database login wizard", "urgency red", "from mail spec2969-owner", "task #2969 Production PG roles", "waits with you:"} {
		i := strings.Index(s, want)
		if i <= at {
			t.Errorf("i lacks %q in its place:\n%s", want, screenText(m))
		}
		at = i
	}
	key(t, m, "x")
	key(t, m, "w")
	if tg := m.field.target; tg.Wait == "" || tg.Tab != "wizard: #2969 prod PG roles" || !strings.HasPrefix(tg.Ref, "waiting item ▶ ") {
		t.Errorf("w target = %+v", tg)
	}
	key(t, m, "esc")
	key(t, m, "M")
	if v := screenText(m); !strings.Contains(v, "about waiting item ▶ wizard: #2969") {
		t.Errorf("M box:\n%s", v)
	}
	key(t, m, "esc")
	m.field.msgs.Items = []nilsson.Message{
		{ID: 1, At: m.now(), Text: "about the item", Sent: true, Target: target(boardRowOf(t, m, "#2969"))},
		{ID: 2, At: m.now(), Text: "about the issue", Sent: true, Target: nilsson.Target{Ref: "issue #3317", Issue: 3317}},
	}
	m.ovRebuild()
	for text, note := range map[string]string{"#2969": "about the item", "#3317": "about the issue"} {
		if got := ansi.Strip(strings.Join(boardRowOf(t, m, text).notes, "\n")); !strings.Contains(got, note) {
			t.Errorf("%s: notes = %q, want %q", text, got, note)
		}
	}
}

// No line of the board is wider than the pane, and every mark stays.
func TestBoardMarksFitThePane(t *testing.T) {
	for _, w := range []int{60, 130, 200} {
		m, _ := boardWaitTest(t, w)
		got := section(m.rows, "Priority board")
		for _, l := range got {
			if ansi.StringWidth(l) > w-2 {
				t.Errorf("width %d: %q", w, l)
			}
		}
		for _, r := range m.rows {
			if r.wait != nil && len(r.lines) != 1 {
				t.Errorf("width %d: an item wraps: %q", w, r.lines)
			}
		}
		all := strings.Join(got, "\n")
		for _, want := range []string{"▶ 4", "▶1", "▶2", "▶3", "▶4", "▶  "} {
			if !strings.Contains(all, want) {
				t.Errorf("width %d lost %q:\n%s", w, want, all)
			}
		}
	}
}

// ticketBoard is a spec with two tickets and a sub-spec with its own, a ticket
// left open under a closed spec, and an issue without one.
var ticketBoard = []forge.Issue{
	{Number: 3317, Title: "Close staging checks", Priority: "High", Open: true, Subs: []int{3318, 3319, 3320}},
	{Number: 3318, Title: "A ticket", Open: true, Parent: 3317},
	{Number: 3319, Title: "Other ticket", Open: true, Parent: 3317},
	{Number: 3320, Title: "A sub-spec", Open: true, Parent: 3317, Subs: []int{3321}},
	{Number: 3321, Title: "Its ticket", Open: true, Parent: 3320},
	{Number: 2379, Title: "David's decisions", Priority: "High", Subs: []int{2380}},
	{Number: 2380, Title: "Left over", Open: true, Parent: 2379},
	{Number: 3400, Title: "Untouched", Priority: "Low", Open: true},
}

const ticketWaits = `{"action":"on the ticket","issue":3318,"tab":"[2] kid-a"},{"action":"second","issue":3319,"tab":"notes"},` +
	`{"action":"deep","issue":3321,"tab":"notes"},{"action":"orphan","issue":2380,"tab":"notes"}`

func ticketTest(t *testing.T, w int) *Model {
	t.Helper()
	m, _ := waitTest(t, w, false)
	if err := os.WriteFile(m.ov.sessions, []byte(`{"version":1,"repo":"o/r","kids":[{"name":"spec3318-owner","tab":"kid-a","issue":3318,"title":"A ticket","state":"working"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	m.Forge = fakeBoard{issues: ticketBoard}
	m.ovFiles(true)
	decide(t, m, ticketWaits)
	m.ov.prs = []gh.OpenPR{{Number: 9, Closes: []int{3319}, ChecksState: "pass"}}
	m.ovRebuild()
	return m
}

// The screen has specs, not their tickets: a ticket's session, PR, ▶ and
// message are on its spec's line, whose i names it. A sub-spec, a ticket with
// no spec above it on the board and an issue without a spec keep their line.
func TestBoardFoldsTicketsIntoTheSpec(t *testing.T) {
	m := ticketTest(t, 160)
	wantBoard(t, m,
		"Priority board · ▶ 5 session PR",
		"No issue · 2",
		"▶5 run the wizard [3]",
		"wizard: #2969 prod PG roles [3]",
		"High · 1",
		"▶1 #3317 Close staging checks [2] ● ✓",
		"▶2 ├─ second [1]",
		"▶3 └─ #3320 A sub-spec [1]",
		"Low · 1",
		"#3400 Untouched",
		"No priority · 1",
		"▶4 #2380 Left over [1]",
	)
	selectRow(t, m, "Close staging")
	key(t, m, "i")
	s := strings.Join(strings.Fields(strings.ReplaceAll(screenText(m), "│", " ")), " ")
	for _, want := range []string{"ticket #3318 A ticket", "spec3318-owner [2] · #3318", "#3319 Other ticket · #9"} {
		if !strings.Contains(s, want) {
			t.Errorf("i lacks %q:\n%s", want, screenText(m))
		}
	}
	key(t, m, "x")
	m.field.msgs.Items = []nilsson.Message{
		{ID: 1, At: m.now(), Text: "about ticket one", Sent: true, Target: nilsson.Target{Ref: "issue #3318", Issue: 3318}},
		{ID: 2, At: m.now(), Text: "about ticket two", Sent: true, Target: nilsson.Target{Ref: "issue #3319", Issue: 3319}},
	}
	m.ovRebuild()
	notes := ansi.Strip(strings.Join(boardRowOf(t, m, "#3317").notes, "\n"))
	for _, want := range []string{"about ticket one", "about ticket two"} {
		if !strings.Contains(notes, want) {
			t.Errorf("spec line's notes lack %q: %q", want, notes)
		}
	}
}

// The snapshot still lists the tickets.
func TestSnapshotKeepsTickets(t *testing.T) {
	m := ticketTest(t, 160)
	if got := strings.Join(section(m.ovRows(400, true), "Priority board"), "\n"); got != ticketSnapshotPin {
		t.Errorf("snapshot board =\n%s", got)
	}
}

const ticketSnapshotPin = `Priority board                session  PR
High · 1
  #3317 Close staging checks
▶ ├─ #3318 A ticket           ● 2 r        spec3318-owner [2] · with you: on the ticket
▶ ├─ #3319 Other ticket                ✓   #9 CI ✓ · with you: second
  └─ #3320 A sub-spec
▶    └─ #3321 Its ticket                   with you: deep
Low · 1
  #3400 Untouched`

// An item with no live tab leaves its line the issue session's tab and agent,
// which enter and the row actions use; a and i stay the item's.
func TestBoardItemWithoutATabKeepsTheSession(t *testing.T) {
	m, h := boardWaitTest(t, 160)
	if err := os.WriteFile(m.ov.sessions, []byte(`{"version":1,"repo":"o/r","kids":[{"name":"kid-a","tab":"[2] kid-a","issue":3317,"state":"working"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	decide(t, m, `{"action":"Sign in","issue":3317,"tab":"nowhere"}`)
	wantLine(t, m, "#3317", "▶ #3317 Close staging checks [2] ●")
	r := boardRowOf(t, m, "#3317")
	if r.tab == nil || r.tab.ID != "w:t2" || r.agent != "kid-a" || r.wait == nil || r.wait.Action != "Sign in" {
		t.Fatalf("row = %+v", r)
	}
	var told []string
	for _, d := range m.waitDetail(r) {
		if d[0] == "tab" {
			told = append(told, d[1])
		}
	}
	if len(told) != 1 || strings.Contains(told[0], "[2]") || !strings.Contains(told[0], "nowhere") {
		t.Errorf("i tells the item's tab as %q", told)
	}
	selectRow(t, m, "#3317")
	key(t, m, "enter")
	if !h.has("tab focus w:t2") {
		t.Errorf("enter did not focus the session's tab: %v", h.calls)
	}

	// A session with no tab keeps its name too.
	if err := os.WriteFile(m.ov.sessions, []byte(waitSessionsJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	decide(t, m, `{"action":"Sign in","issue":3317,"tab":"nowhere"}`)
	if r := boardRowOf(t, m, "#3317"); r.agent != "spec3317-owner" || r.wait == nil {
		t.Errorf("row = %+v", r)
	}
}

// A blocked session whose PR closes an issue that needs triage and is not on
// the project puts its ▶ on that issue's line, also for the designer.
func TestBoardBlockedSessionOnATriageIssue(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	if err := os.WriteFile(m.ov.sessions, []byte(`{"version":1,"repo":"o/r","kids":[{"name":"kid-a","tab":"[2] kid-a","pr":9100,"state":"working"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	decide(t, m, "")
	m.ovSetTabs("", []nilsson.Tab{{ID: "w:t2", Pos: 2, Label: "[2] kid-a", Status: "blocked", Agents: []string{"kid-a"}}}, nil)
	m.ov.prs = []gh.OpenPR{{Number: 9100, Title: "feat: x", Closes: []int{9000}}}
	m.ov.triage = []gh.TriageIssue{triaged(9000, "Untriaged thing")}
	for _, role := range []string{"", "designer"} {
		m.ov.role = role
		m.ovRebuild()
		if r := boardRowOf(t, m, "#9000"); r.wait == nil {
			t.Errorf("role %q: #9000 has no item:\n%s", role, screenText(m))
		}
		if s := strings.Join(boardText(m), "\n"); strings.Count(s, "kid-a is blocked") != 0 || strings.Contains(s, "No issue") {
			t.Errorf("role %q: a second line:\n%s", role, s)
		}
	}
}

// enter goes to no session tab of another machine than the item's: it says
// where the item is, or does nothing when the item is on this one.
func TestBoardItemOnAnotherMachineThanItsLine(t *testing.T) {
	for _, c := range []struct{ item, session, status, ref string }{
		{item: "box", status: "on box: tab nowhere", ref: "waiting item ▶ nowhere on box ("},
		{session: "box", ref: "waiting item ▶ nowhere ("},
	} {
		m, h := boardWaitTest(t, 160)
		if err := os.WriteFile(m.ov.sessions, []byte(`{"version":1,"repo":"o/r","kids":[{"name":"kid-a","tab":"[2] kid-a","issue":3317,"state":"working","machine":"`+c.session+`"}]}`), 0o600); err != nil {
			t.Fatal(err)
		}
		decide(t, m, `{"action":"Sign in","issue":3317,"tab":"nowhere","machine":"`+c.item+`"}`)
		if c.session != "" {
			m.ovSetTabs(c.session, []nilsson.Tab{{ID: "w:t2", Pos: 2, Label: "kid-a", Status: "working", Agents: []string{"kid-a"}, Machine: c.session}}, nil)
			m.ovSetTabs("", nil, nil)
		}
		if r := boardRowOf(t, m, "#3317"); r.tab == nil || r.tab.Machine != c.session || r.wait == nil {
			t.Fatalf("item %q: row = %+v\n%s", c.item, r, screenText(m))
		}
		// A message about the line names the item's machine, not the session's.
		if ref := rowRef(boardRowOf(t, m, "#3317")); !strings.HasPrefix(ref, c.ref) {
			t.Errorf("item %q, session %q: rowRef = %q", c.item, c.session, ref)
		}
		m.status = ""
		selectRow(t, m, "#3317")
		key(t, m, "enter")
		if m.status != c.status || h.has("tab focus w:t2") {
			t.Errorf("item %q, session %q: status = %q, calls = %v", c.item, c.session, m.status, h.calls)
		}
	}
}
