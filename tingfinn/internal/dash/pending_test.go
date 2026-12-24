package dash

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

var pendingIssues = []forge.Issue{
	{Number: 10, Title: "Export as CSV", Priority: "High", Open: true},
	{Number: 11, Title: "Move the backups", Priority: "High", Open: true},
	{Number: 12, Title: "Blocked and held", Priority: "High", Open: true},
	{Number: 13, Title: "Waits for a merge", Priority: "Medium", Open: true},
	{Number: 14, Title: "Its merge is over", Priority: "Medium", Open: true},
	{Number: 15, Title: "Ready but no slot", Priority: "Medium", Open: true},
	{Number: 16, Title: "Ready", Priority: "Low", Open: true},
	{Number: 17, Title: "Marked next and blocked", Priority: "Low", Open: true},
	{Number: 20, Title: "The spec", Priority: "Low", Open: true, Subs: []int{21, 22}, Total: 2},
	{Number: 21, Title: "A ticket", Parent: 20, Open: true},
	{Number: 22, Title: "Another ticket", Parent: 20, Open: true},
	{Number: 30, Title: "Closed one", Priority: "Low"},
}

const pendingOrder = `{"order":[
{"number":16,"title":"Ready","reason":"Low"},
{"number":15,"title":"Ready but no slot","tickets":0,"reason":"Low"}],
"waiting":[
{"number":17,"title":"Marked next and blocked","next":"2026-12-22T00:00:00Z","blocked":true,"reason":"blocked by #3"},
{"number":10,"title":"Export as CSV","blocked":true,"reason":"blocked by o/other#5"},
{"number":11,"title":"Move the backups","blocked":false,"reason":"limit on unfinished specs (2 of 2)"},
{"number":12,"title":"Blocked and held","blocked":true,"reason":"held by the standing orders: David's; blocked by #3"},
{"number":20,"title":"The spec","blocked":false,"reason":"no Priority"}]}`

const pendingUpcoming = `[
{"issue":11,"what":"backups","gate":"your window"},
{"issue":13,"what":"waits","after":[{"issue":7,"on":"merge"}]},
{"issue":14,"what":"over","after":[{"issue":8,"on":"apply"}]},
{"issue":21,"what":"a ticket's item","after":[{"issue":7,"on":"merge"}]},
{"issue":30,"short":"Closed work","what":"the long text","after":[{"issue":7,"on":"apply:staging"}]},
{"issue":99,"what":"not on the board","gate":"a date"},
{"what":"no issue at all","waits_for":"the registrar"}]`

// plan puts upcoming on m's decisions file and reads it again.
func plan(t *testing.T, m *Model, upcoming string) {
	t.Helper()
	data, err := os.ReadFile(m.ov.decisions)
	if err != nil {
		t.Fatal(err)
	}
	doc := map[string]json.RawMessage{}
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatal(err)
	}
	doc["upcoming"] = json.RawMessage(upcoming)
	if data, err = json.Marshal(doc); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(m.ov.decisions, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sidePath(m.ov.decisions, ".applied.jsonl"), []byte(`{"issue":8,"stage":"prod","time":"2026-12-22T00:00:00Z","source":"by hand"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	m.ovRebuild()
}

// pendingModel is a board at width w with pendingIssues, pendingOrder and
// pendingUpcoming, and every agent slot taken.
func pendingModel(t *testing.T, w int) *Model {
	t.Helper()
	m, _ := boardWaitTest(t, w)
	m.Forge = fakeBoard{issues: pendingIssues}
	drive(t, m, m.ovLoad(true, true))
	withSlots(t, m, &fakeSlots{order: pendingOrder, status: `{"spec":{"used":0,"total":8},"agent":{"used":12,"total":12}}`})
	plan(t, m, pendingUpcoming)
	return m
}

// boardAt is where the board line holding text stands, -1 = on none.
func boardAt(m *Model, text string) int {
	return slices.IndexFunc(boardText(m), func(l string) bool { return strings.Contains(l, text) })
}

func wantLines(t *testing.T, m *Model, want ...string) {
	t.Helper()
	for _, w := range want {
		_, ref, _ := strings.Cut(w, " ")
		if got := squeezed(t, m, ref); !strings.HasPrefix(got, w) {
			t.Errorf("line = %q, want it to start %q", got, w)
		}
	}
}

func wantIn(t *testing.T, got string, want ...string) {
	t.Helper()
	for _, w := range want {
		if !strings.Contains(got, w) {
			t.Errorf("i lacks %q:\n%s", w, got)
		}
	}
}

func TestThePlaceSaysBlockedOrPending(t *testing.T) {
	m := pendingModel(t, 160)
	wantLines(t, m, "⊘ #17", "⊘ #10", "◷ #11", "⊘ #12", "⊘ #13", "◷ #14", "◷ #15", "◷ #16", "◷ #20")
	for _, l := range boardText(m) {
		if strings.HasPrefix(l, "–") {
			t.Errorf("a – is left: %q", l)
		}
	}
	if boardAt(m, "#21") >= 0 || boardAt(m, "#22") >= 0 {
		t.Errorf("a ticket has a line:\n%s", strings.Join(boardText(m), "\n"))
	}
	if boardAt(m, "Next · 1") > boardAt(m, "#17") || !strings.Contains(boardRowOf(t, m, "#17").lines[0], warnSt.Render("⊘ ")) {
		t.Errorf("the next mark is gone:\n%s", screenText(m))
	}
	wantIn(t, aboutText(t, m, "#10"), "place: ⊘ blocked by another issue", "blocked by o/other#5")
	wantIn(t, aboutText(t, m, "#11"), "place: ◷ pending", "waits: your window", "limit on unfinished specs (2 of 2)")
	wantIn(t, aboutText(t, m, "#12"), "held by the standing orders", "blocked by #3")
	wantIn(t, aboutText(t, m, "#13"), "place: ⊘", "waits: after #7 merge")
	wantIn(t, aboutText(t, m, "#14"), "place: ◷", "waits: what it waited for is over")
	wantIn(t, aboutText(t, m, "#15"), "no free agent slot (12/12)")
	wantIn(t, aboutText(t, m, "#20"), "place: ◷", "no Priority", "ticket: #21 A ticket · after #7 merge")
}

// Blocked wins over pending, and i gives both.
func TestBlockedAndPendingIsBlocked(t *testing.T) {
	m := pendingModel(t, 160)
	plan(t, m, `[{"issue":10,"what":"x","gate":"your window"},{"issue":11,"what":"y","after":[{"issue":7,"on":"apply:staging"}]}]`)
	wantLines(t, m, "⊘ #10", "⊘ #11")
	wantIn(t, aboutText(t, m, "#10"), "blocked by o/other#5", "waits: your window")
	wantIn(t, aboutText(t, m, "#11"), "limit on unfinished specs", "waits: after #7 apply:staging")
}

// A number stands before an icon, and an order stored without the field says
// only that the item waits.
func TestANumberWinsAndAnOrderWithoutTheFieldIsPending(t *testing.T) {
	m := pendingModel(t, 160)
	withSlots(t, m, &fakeSlots{status: `{"spec":{"used":0,"total":8},"agent":{"used":0,"total":12}}`,
		order: `{"order":[{"number":16,"reason":"Low"}],"waiting":[{"number":10,"reason":"blocked by #3"}]}`})
	plan(t, m, `[{"issue":16,"what":"x","after":[{"issue":7,"on":"merge"}]}]`)
	wantLines(t, m, "1 #16", "◷ #10")
}

func TestPlannedWorkWithoutALineIsUnderNoIssue(t *testing.T) {
	m := pendingModel(t, 160)
	wantLines(t, m, "◷ #30 Closed work", "◷ #99 not on the board")
	noIssue, next := boardAt(m, "No issue · "), boardAt(m, "Next · ")
	for _, text := range []string{"#30 Closed work", "#99 not", "◷ no issue at all"} {
		if i := boardAt(m, text); i < noIssue || i > next {
			t.Errorf("%q is at %d, not under No issue (%d to %d):\n%s", text, i, noIssue, next, screenText(m))
		}
	}
	if s, p, d := boardAt(m, "Search grilling"), boardAt(m, "#99 not"), boardAt(m, "Old work"); s < 0 || p < s || d < p {
		t.Errorf("order of No issue: session %d, planned %d, done %d", s, p, d)
	}
	if boardAt(m, "a ticket's item") >= 0 {
		t.Error("a ticket's item has a line")
	}
	wantIn(t, aboutText(t, m, "#30"), "task: #30 the long text", "waits: after #7 apply:staging", "place: ◷")
	wantIn(t, aboutText(t, m, "no issue at all"), "waits: ← the registrar", "place: ◷")

	// Dropped, or moved to waiting: the line goes.
	plan(t, m, `[{"issue":30,"short":"Closed work","what":"x","also":[31]}]`)
	if boardAt(m, "#99 not") >= 0 || boardAt(m, "no issue at all") >= 0 {
		t.Errorf("a dropped item stays:\n%s", screenText(m))
	}
	wantIn(t, aboutText(t, m, "#30"), "waits: no wait recorded", "also: +#31")
	plan(t, m, `[]`)
	if boardAt(m, "Closed work") >= 0 {
		t.Errorf("a dropped item stays:\n%s", screenText(m))
	}
}

// An item without the field has the issue its what leads with, as snapshot's
// Upcoming has; one issue's items are all on its line.
func TestAPlanNamingItsIssueInItsTextIsOnThatLine(t *testing.T) {
	m := pendingModel(t, 160)
	plan(t, m, `[{"what":"#10 the export","after":[{"issue":7,"on":"merge"}]},
		{"issue":11,"what":"a","gate":"your window"},
		{"what":"#11 b","after":[{"issue":9,"on":"merge"}]},
		{"what":"#99 far off","gate":"a date"}]`)
	wantLines(t, m, "⊘ #10", "⊘ #11", "◷ #99 far off")
	if boardAt(m, "the export") >= 0 {
		t.Errorf("a second line for #10:\n%s", screenText(m))
	}
	wantIn(t, aboutText(t, m, "#10"), "waits: after #7 merge")
	wantIn(t, aboutText(t, m, "#11"), "your window", "after #9 merge")
	wantIn(t, aboutText(t, m, "#99"), "task: #99 far off", "waits: a date")
}

func TestPlannedWorkMovedToWaitingLosesItsLine(t *testing.T) {
	m := pendingModel(t, 160)
	wantLines(t, m, "◷ #99 not on the board")
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "you: ask", What: "#99 pick a date", Issue: 99}}
	plan(t, m, `[]`)
	if boardAt(m, "◷ #99") >= 0 || boardAt(m, "not on the board") >= 0 {
		t.Errorf("the planned line stays:\n%s", screenText(m))
	}
}

// A ticket's wait alone gives its spec no icon and adds no line.
func TestATicketsOwnWaitLeavesItsSpecsPlace(t *testing.T) {
	m := pendingModel(t, 160)
	withSlots(t, m, &fakeSlots{status: `{"spec":{"used":0,"total":8},"agent":{"used":0,"total":12}}`, order: `{"order":[],"waiting":[{"number":10}]}`})
	plan(t, m, `[{"issue":21,"what":"x","after":[{"issue":7,"on":"merge"}]}]`)
	if got := squeezed(t, m, "#20"); !strings.HasPrefix(got, "#20") {
		t.Errorf("the spec has an icon: %q", got)
	}
	if boardAt(m, "#21") >= 0 {
		t.Errorf("the ticket has a line:\n%s", screenText(m))
	}
	wantIn(t, aboutText(t, m, "#20"), "ticket: #21 A ticket · after #7 merge")
}

func TestPlannedWorkShowsWhileTheBoardIsUnreadable(t *testing.T) {
	m, _ := boardWaitTest(t, 160)
	m.ov.board = nil
	m.Forge = fakeBoard{err: errors.New("forge down")}
	drive(t, m, m.ovLoad(true, true))
	plan(t, m, pendingUpcoming)
	wantLines(t, m, "◷ #11 backups", "◷ #13 waits", "◷ #21 a ticket's item")
}

// A spec under a larger issue keeps its nested line, also when a plan is all
// there is about it.
func TestAPlannedSpecUnderALargerIssueKeepsItsLine(t *testing.T) {
	m := pendingModel(t, 160)
	m.Forge = fakeBoard{issues: []forge.Issue{
		{Number: 40, Title: "Umbrella", Priority: "Low", Open: true, Subs: []int{41}, Total: 1},
		{Number: 41, Title: "Spec under it", Parent: 40, Open: true, Subs: []int{42}, Total: 1},
		{Number: 42, Title: "Its ticket", Parent: 41, Open: true},
	}}
	drive(t, m, m.ovLoad(true, true))
	plan(t, m, `[{"issue":41,"what":"x","after":[{"issue":7,"on":"merge"}]}]`)
	wantLines(t, m, "⊘ └─ #41")
}

func TestDesignerKeepsNoPlannedLinesUnderNoIssue(t *testing.T) {
	m := pendingModel(t, 160)
	issues := slices.Clone(pendingIssues)
	issues[0].Labels = []string{"design"}
	m.Forge, m.ov.role = fakeBoard{issues: issues}, "designer"
	drive(t, m, m.ovLoad(true, true))
	wantLines(t, m, "⊘ #10")
	for _, gone := range []string{"#99", "no issue at all", "Closed work", "#11"} {
		if boardAt(m, gone) >= 0 {
			t.Errorf("%q shows:\n%s", gone, screenText(m))
		}
	}
}

func TestThePlacesAlignAtEveryWidth(t *testing.T) {
	for _, w := range []int{60, 130, 200} {
		for _, ready := range []int{1, 10} {
			m := pendingModel(t, w)
			// ready items before #16, which gives it the place ready+1.
			var items []string
			for i := range ready {
				items = append(items, fmt.Sprintf(`{"number":%d,"reason":"Low"}`, 500+i))
			}
			items = append(items, `{"number":16,"reason":"Low"}`)
			withSlots(t, m, &fakeSlots{status: `{"spec":{"used":0,"total":8},"agent":{"used":0,"total":12}}`,
				order: `{"order":[` + strings.Join(items, ",") + `],"waiting":[{"number":10,"blocked":true},{"number":11}]}`})
			at := map[int]bool{}
			refs := []string{"#16", "#10", "#11", "#13", "#99"}
			if ready > 1 {
				refs = append(refs, "#500") // place 1 beside place 11
			}
			for _, ref := range refs {
				line := ansi.Strip(boardRowOf(t, m, ref).lines[0])
				before, _, _ := strings.Cut(line, ref)
				at[ansi.StringWidth(before)] = true
			}
			if len(at) != 1 {
				t.Errorf("width %d, %d ready: the refs start at %v:\n%s", w, ready, at, screenText(m))
			}
			for _, r := range sectionRows(m.rows, "Priority board") {
				if got := ansi.StringWidth(r.lines[0]); got > w {
					t.Errorf("width %d: a line is %d wide: %q", w, got, ansi.Strip(r.lines[0]))
				}
			}
			wantLines(t, m, fmt.Sprintf("%d #16", ready+1), "⊘ #10", "◷ #11", "⊘ #13")
		}
	}
}

func TestHelpSaysWhatThePlaceIconsMean(t *testing.T) {
	got := ansi.Strip(helpModal{}.view(nil))
	wantIn(t, got, "⊘  blocked by another issue", "◷  pending: a date, a gate, a hold, a lock, a free slot, a missing Priority or the limit", "on unfinished specs")
}

// Also when another of the issue's items records no wait.
func TestAFinishedWaitIsSaidBesideAnItemWithoutOne(t *testing.T) {
	m := pendingModel(t, 160)
	plan(t, m, `[{"issue":14,"what":"a"},{"issue":14,"what":"b","after":[{"issue":8,"on":"apply"}]}]`)
	wantIn(t, aboutText(t, m, "#14"), "waits: what it waited for is over")
}

func TestANumberMarkedNextStaysYellow(t *testing.T) {
	m := pendingModel(t, 160)
	withSlots(t, m, &fakeSlots{status: `{"spec":{"used":0,"total":8},"agent":{"used":0,"total":12}}`,
		order: `{"order":[{"number":16,"next":"2026-12-22T00:00:00Z","reason":"Low"}],"waiting":[]}`})
	if line := boardRowOf(t, m, "#16").lines[0]; !strings.Contains(line, warnSt.Render("1 ")) || boardAt(m, "Next · 1") > boardAt(m, "#16") {
		t.Errorf("the marked number: %q\n%s", line, screenText(m))
	}
}

// An upcoming item's short that leads with the line's own number does not
// repeat it on the screen; the snapshot keeps the short as it is.
func TestALineNamesItsNumberOnce(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Upcoming = append(m.ov.doc.Upcoming,
		nilsson.Upcoming{Issue: 4200, Short: "#4200 CI runner setup"},
		nilsson.Upcoming{Issue: 9200, Short: "#9200 go-live"},
		nilsson.Upcoming{Issue: 4100, Short: "#41 follow-up"})
	got := priorityText(m)
	for _, want := range []string{"#4200 CI runner setup", "#9200 go-live", "#4100 #41 follow-up"} {
		if !strings.Contains(got, want) {
			t.Errorf("the board lacks %q:\n%s", want, got)
		}
	}
	for _, not := range []string{"#4200 #4200", "#9200 #9200"} {
		if strings.Contains(got, not) {
			t.Errorf("the number is repeated:\n%s", got)
		}
	}
	if snap := strings.Join(section(m.ovRows(200, true), "Priority board"), "\n"); !strings.Contains(snap, "#4200 #4200 CI runner setup") {
		t.Errorf("the snapshot changed:\n%s", snap)
	}
}
