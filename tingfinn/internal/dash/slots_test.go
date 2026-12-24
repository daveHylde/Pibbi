package dash

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

const (
	statusJSON = `{"spec":{"used":3,"total":8},"agent":{"used":12,"total":24},"heavy":{"used":2,"total":2},"unfinishedSpecs":{"limit":20}}`
	orderJSON  = `{"repo":"o/r","order":[
		{"number":4200,"title":"Unsorted","priority":null,"next":"2026-12-22T09:00:00.000Z","approved":true,"reason":"next · opened 1 day ago"},
		{"number":3117,"title":"Keycloak admin apply","priority":"Urgent","next":null,"approved":true,"reason":"Urgent · opened 3 days ago"},
		{"number":2481,"title":"Secrets spec","priority":"High","next":null,"started":true,"approved":true,"reason":"High · started · unblocks 2 · opened 9 days ago"},
		{"number":3999,"title":"Untouched sub","priority":"High","next":null,"approved":true,"reason":"High (from #2481) · opened 2 days ago"},
		{"number":7777,"title":"Not on the project","priority":"Low","next":null,"approved":true,"reason":"Low · opened 1 day ago"}],
	"waiting":[
		{"number":3068,"title":"Sops key","priority":"Medium","next":null,"reason":"lock db held by o/r#2481"},
		{"number":4000,"title":"Stray fix","priority":"Low","next":null,"blocked":true,"reason":"blocked by #3117; labelled on-hold"},
		{"number":4100,"title":"Odd level","priority":null,"next":null,"reason":"no Priority"}],
	"circles":[]}`
)

// fakeSlots answers slots.ts's commands and records them.
type fakeSlots struct {
	status, order string
	statusErr     error
	orderErr      error
	nextErr       error
	calls         []string
}

func (f *fakeSlots) run(_ context.Context, script string, args ...string) ([]byte, error) {
	f.calls = append(f.calls, strings.Join(args, " "))
	switch args[0] {
	case "status":
		return []byte(f.status), f.statusErr
	case "order":
		return []byte(f.order), f.orderErr
	case "next":
		return nil, f.nextErr
	}
	return nil, nil
}

func withSlots(t *testing.T, m *Model, f *fakeSlots) {
	t.Helper()
	m.SlotsScript, m.slots = "slots.ts", f.run
	drive(t, m, m.slotsLoad())
}

// The card shows used and total per type and the limit on unfinished specs,
// used of it too once the command says it; no CPU, memory or AI usage.
func TestSlotsCard(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.SlotsScript = "slots.ts"
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "SLOTS  checking…") {
		t.Errorf("no checking card:\n%s", s)
	}
	f := &fakeSlots{status: statusJSON, order: `{"order":[],"waiting":[]}`}
	withSlots(t, m, f)
	s := screenText(m)
	for _, want := range []string{"SLOTS", "specs  ███░░░░ 3/8", "agents ████░░░ 12/24", "heavy  ███████ 2/2", "unfinished limit 20"} {
		if !strings.Contains(s, want) {
			t.Errorf("slots card missing %q:\n%s", want, s)
		}
	}
	for _, gone := range []string{"CAPACITY", "cpu ", "mem ", "5h ", "usage window", "G free"} {
		if strings.Contains(s, gone) {
			t.Errorf("screen still shows %q:\n%s", gone, s)
		}
	}
	for _, want := range []string{"status --json", "order --json --cached --repo o/r"} {
		if !slices.Contains(f.calls, want) {
			t.Errorf("calls %v lack %q", f.calls, want)
		}
	}
	f.status = strings.Replace(statusJSON, `{"limit":20}`, `{"used":14,"limit":20}`, 1)
	withSlots(t, m, f)
	if s := screenText(m); !strings.Contains(s, "unfinished 14/20") || strings.Contains(s, "unfinished limit") {
		t.Errorf("unfinished specs used of the limit:\n%s", s)
	}
}

// A failing command is one error line in the card; the rest of the board works.
func TestSlotsErrorKeepsTheBoard(t *testing.T) {
	m := boardModel(t)
	m.Update(tea.WindowSizeMsg{Width: 130, Height: 60})
	f := &fakeSlots{status: statusJSON, order: orderJSON}
	withSlots(t, m, f)
	f.orderErr = errors.New("work-order: could not read o/r from GitHub: no network")
	withSlots(t, m, f)
	s := screenText(m)
	for _, want := range []string{"SLOTS  ✘ error", "work-order: could", "specs  ███", "#3117 Keycloak"} {
		if !strings.Contains(s, want) {
			t.Errorf("screen missing %q:\n%s", want, s)
		}
	}
	if got := iText(t, m, 3117); !strings.Contains(got, "Urgent · opened 3 days ago") {
		t.Errorf("the last order's reason is gone: %s", got)
	}
	f.status, f.statusErr, f.orderErr = "", errors.New("slots: /x/slots.ts not found"), nil
	withSlots(t, m, f)
	s = screenText(m)
	if !strings.Contains(s, "slots: /x/slot") || strings.Contains(s, "specs  ███") || !strings.Contains(s, "#3117 Keycloak") {
		t.Errorf("status error:\n%s", s)
	}
	f.status, f.statusErr = "not json", nil
	withSlots(t, m, f)
	if s := screenText(m); !strings.Contains(s, "SLOTS  ✘ error") {
		t.Errorf("unreadable status:\n%s", s)
	}
}

// The priority board carries the order: each issue once, with its place; the
// command's reason, or what it waits for, is in i, not on the line. Marked ones
// stand first.
func TestOrderOnThePriorityBoard(t *testing.T) {
	m := boardModel(t)
	withSlots(t, m, &fakeSlots{status: statusJSON, order: orderJSON})
	rows := m.ovRows(160, false)
	got := section(rows, "Priority board")[1:]
	text := strings.Join(got, "\n")
	at := 0
	for _, line := range []struct {
		start  string
		n      int
		reason string // in i, not on the line
	}{
		{"Next · 1", 0, ""},
		{"1  #4200 Unsorted", 4200, "next · opened 1 day ago"},
		{"Urgent · 1", 0, ""},
		{"2  #3117 Keycloak", 3117, "Urgent · opened 3 days ago"},
		{"High · 1", 0, ""},
		{"3  #2481 Secrets spec", 2481, "High · started · unblocks 2 · opened 9 days ago"},
		{"└─ #3097 rw keys", 0, ""},
		{"Medium · 1", 0, ""},
		{"◷  #3068 Sops key", 3068, "lock db held by o/r#2481"},
		{"Low · 2", 0, ""},
		{"5  #7777 Not on the project", 7777, "Low · opened 1 day ago"},
		{"⊘  #4000 Stray fix", 4000, "blocked by #3117; labelled on-hold"},
		{"◷  #4100 Odd level", 4100, "no Priority"},
	} {
		i := slices.IndexFunc(got[at:], func(l string) bool { return strings.Contains(l, line.start) })
		if i < 0 {
			t.Fatalf("no line %q after line %d:\n%s", line.start, at, text)
		}
		at += i
		if line.reason == "" {
			continue
		}
		if strings.Contains(got[at], line.reason) {
			t.Errorf("line %q shows the reason %q", got[at], line.reason)
		}
		if full := iText(t, m, line.n); !strings.Contains(full, line.reason) {
			t.Errorf("i on #%d lacks %q: %s", line.n, line.reason, full)
		}
	}
	for _, ref := range []string{"#4200 ", "#3117 ", "#7777 "} {
		if n := strings.Count(text, ref); n != 1 {
			t.Errorf("%slisted %d times:\n%s", ref, n, text)
		}
	}
	for _, w := range []int{90, 200} {
		m.Update(tea.WindowSizeMsg{Width: w, Height: 80})
		for _, l := range strings.Split(ansi.Strip(m.View()), "\n") {
			if ansi.StringWidth(l) > w {
				t.Errorf("w=%d: line wider than the pane: %q", w, l)
			}
		}
	}
	m.Update(tea.WindowSizeMsg{Width: 90, Height: 80})
	selectRow(t, m, "#3068 Sops")
	key(t, m, "i")
	if s := screenText(m); !strings.Contains(s, "order") || !strings.Contains(s, "lock db held by o/r#2481") {
		t.Errorf("i lacks the order's reason:\n%s", s)
	}
}

// f marks the selected item as next with the command herr-nilsson runs, then
// reads the order again; on a marked item it takes the mark off. n never does.
func TestNextKey(t *testing.T) {
	m := boardModel(t)
	m.Update(tea.WindowSizeMsg{Width: 130, Height: 60})
	f := &fakeSlots{status: statusJSON, order: orderJSON}
	withSlots(t, m, f)
	for _, c := range []struct{ row, call, hint, done string }{
		{"#3117 Keycloak", "next 3117 --repo o/r", "f next", "#3117 is next"},
		{"#4200 Unsorted", "unnext 4200 --repo o/r", "f unnext", "#4200 is no longer next"},
	} {
		selectRow(t, m, c.row)
		if s := screenText(m); !strings.Contains(s, c.hint) {
			t.Errorf("no %q hint:\n%s", c.hint, s)
		}
		f.calls = nil
		key(t, m, "n")
		if len(f.calls) != 0 {
			t.Errorf("n changed the order: %v", f.calls)
		}
		selectRow(t, m, c.row)
		key(t, m, "f")
		if len(f.calls) == 0 || f.calls[0] != c.call || !slices.Contains(f.calls, "order --json --cached --repo o/r") {
			t.Errorf("f on %s ran %v", c.row, f.calls)
		}
		if m.status != c.done {
			t.Errorf("status %q, want %q", m.status, c.done)
		}
	}
	f.nextErr = errors.New("work-order: #3117 of o/r has started: a next mark ends when work starts")
	selectRow(t, m, "#3117 Keycloak")
	key(t, m, "f")
	if m.status != f.nextErr.Error() {
		t.Errorf("refusal shown as %q", m.status)
	}
	selectRow(t, m, "#2481 Secrets")
	if s := screenText(m); strings.Contains(s, "f next") {
		t.Errorf("next offered on a started item:\n%s", s)
	}
	f.calls = nil
	key(t, m, "f")
	if len(f.calls) != 0 {
		t.Errorf("f on a started item ran %v", f.calls)
	}
	selectRow(t, m, "#3097 rw keys")
	f.calls = nil
	key(t, m, "f")
	if len(f.calls) != 0 {
		t.Errorf("f on an item outside the order ran %v", f.calls)
	}
	// A read still in flight when the mark is set is followed by another.
	m.ov.busyOrder = true
	if cmd := m.orderLoad(); cmd != nil || !m.ov.orderAgain {
		t.Fatal("a second order read started, or was forgotten")
	}
	m.ov.busyOrder = false
	f.calls = nil
	drive(t, m, m.orderLoad())
	if got := len(f.calls); got != 2 {
		t.Errorf("%d order reads, want the one and its repeat", got)
	}
}

func TestSnapshotShowsSlotsAndOrder(t *testing.T) {
	m := boardModel(t)
	m.SlotsScript, m.slots = "slots.ts", (&fakeSlots{status: statusJSON, order: orderJSON}).run
	runSync(m, m.slotsLoad())
	s := ansi.Strip(strings.Join(func() (out []string) {
		for _, r := range m.ovRows(snapshotWidth, true) {
			out = append(out, r.lines...)
		}
		return
	}(), "\n"))
	for _, want := range []string{"slots: specs 3/8 · agents 12/24 · heavy 2/2 · unfinished specs: limit 20", "lock db held by o/r#2481"} {
		if !strings.Contains(s, want) {
			t.Errorf("snapshot lacks %q:\n%s", want, s)
		}
	}
}

// Slots runs the script with node, and its error is the script's own line, or
// that it is not there.
func TestSlotsRunsTheScript(t *testing.T) {
	cx := context.Background()
	script := filepath.Join(t.TempDir(), "slots.ts")
	write := func(body string) {
		if err := os.WriteFile(script, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("const a: string = process.argv.slice(2).join(' ');\nconsole.log(a);\n")
	if out, err := Slots(cx, script, "status", "--json"); err != nil || strings.TrimSpace(string(out)) != "status --json" {
		t.Errorf("Slots = %q, %v", out, err)
	}
	write("console.error('warning: x');\nconsole.error('slots: bad machine file');\nprocess.exit(1);\n")
	if _, err := Slots(cx, script, "status"); err == nil || err.Error() != "slots: bad machine file" {
		t.Errorf("err = %v", err)
	}
	write("process.exit(2);\n")
	if _, err := Slots(cx, script, "status"); err == nil || !strings.HasPrefix(err.Error(), "slots: ") {
		t.Errorf("err = %v", err)
	}
	if _, err := Slots(cx, script+".gone", "status"); err == nil || err.Error() != "slots: "+script+".gone not found" {
		t.Errorf("err = %v", err)
	}
}

// At the limit on unfinished specs, the count is coloured as full.
func TestSlotsCardAtTheLimit(t *testing.T) {
	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	m, _, _ := overviewTest(t)
	withSlots(t, m, &fakeSlots{status: strings.Replace(statusJSON, `{"limit":20}`, `{"used":20,"limit":20}`, 1), order: `{}`})
	if card := strings.Join(m.slotsCard(), "\n"); !strings.Contains(card, warnSt.Render("20/20")) {
		t.Errorf("unfinished at the limit:\n%q", card)
	}
}

// roomStatus is a status with a room, 3 running jobs (one the CI runner's) and
// as many waiting ones as given.
func roomStatus(waiting ...string) string {
	jobs := []string{
		`{"state":"running","size":"L","cores":8,"memoryGb":8,"command":"bun run check","repo":"o/Pibbi","pid":1,"ci":false}`,
		`{"state":"running","size":"M","cores":4,"memoryGb":4,"command":"/usr/local/lib/ci-runner/hold c o/Jobbi 1 test","repo":null,"pid":2,"ci":true}`,
		`{"state":"running","size":"S","cores":2,"memoryGb":2,"command":null,"repo":null,"pid":null,"ci":null}`,
	}
	for _, size := range waiting {
		jobs = append(jobs, `{"state":"waiting","size":"`+size+`","cores":4,"memoryGb":4,"command":"dotnet test\nJobbi.sln","repo":"o/Jobbi","pid":3,"ci":false}`)
	}
	return strings.TrimSuffix(statusJSON, "}") + `,"room":{"cores":{"used":14,"total":16,"small":4},"memoryGb":{"used":14,"total":32,"small":4}},"jobs":[` + strings.Join(jobs, ",") + `]}`
}

// With a room the card and the snapshot give cores and memory, not a count of
// heavy slots, and each job's size; past 6 jobs
// the rest are counted, with their sizes.
func TestSlotsCardShowsTheRoomAndTheJobs(t *testing.T) {
	m, _, _ := overviewTest(t)
	withSlots(t, m, &fakeSlots{status: roomStatus("XL", "XXL", "M", "S", "L"), order: `{}`})
	got := ansi.Strip(strings.Join(m.slotsCard(), "\n"))
	want := strings.Join([]string{
		"SLOTS",
		"specs  ███░░░░ 3/8",
		"agents ████░░░ 12/24",
		"cores  ██████░ 14/16",
		"memory ███░░░░ 14/32G",
		"S only 4 cores 4G",
		"unfinished limit 20",
		"● L   Pibbi bun run check",
		"● M   CI",
		"● S   ?",
		"◌ XL  Jobbi dotnet test Jobbi.sln",
		"◌ XXL Jobbi dotnet test Jobbi.sln",
		"◌ M   Jobbi dotnet test Jobbi.sln",
		"+2 more: S L",
	}, "\n")
	if got != want {
		t.Errorf("card:\n%s\nwant:\n%s", got, want)
	}
	b := &ovBuilder{w: 1000}
	m.slotsRows(b)
	var snap []string
	for _, r := range b.rows {
		snap = append(snap, r.lines...)
	}
	line := "slots: specs 3/8 · agents 12/24 · cores 14/16 · memory 14/32G · S only 4 cores 4G · running L M S · waiting XL XXL M S L · unfinished specs: limit 20"
	if s := ansi.Strip(strings.Join(snap, "\n")); !strings.Contains(s, line) {
		t.Errorf("snapshot:\n%s\nwant:\n%s", s, line)
	}
}

// A status without a room, from a machine file without one or from an older
// slot command, shows the count of heavy slots; a full room is yellow.
func TestSlotsCardWithoutARoom(t *testing.T) {
	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	m, _, _ := overviewTest(t)
	unknown := strings.TrimSuffix(statusJSON, "}") + `,"room":{"cores":{"used":4,"total":null,"small":null},"memoryGb":{"used":4,"total":null,"small":null}},"jobs":[{"state":"running","size":"M"}]}`
	for _, status := range []string{statusJSON, unknown} {
		withSlots(t, m, &fakeSlots{status: status, order: `{}`})
		card := ansi.Strip(strings.Join(m.slotsCard(), "\n"))
		if !strings.Contains(card, "heavy  ███████ 2/2") || strings.Contains(card, "cores") || strings.Contains(card, "●") {
			t.Errorf("card without a room:\n%s", card)
		}
	}
	withSlots(t, m, &fakeSlots{status: strings.Replace(roomStatus(), `"used":14,"total":16`, `"used":16,"total":16`, 1), order: `{}`})
	if card := strings.Join(m.slotsCard(), "\n"); !strings.Contains(card, warnSt.Render("16/16")) {
		t.Errorf("a full room:\n%q", card)
	}
}

// The snapshot says what failed, and nothing of slots it has not read.
func TestSnapshotSlotsErrors(t *testing.T) {
	m := boardModel(t)
	snapshot := func() string {
		b := &ovBuilder{w: snapshotWidth}
		m.slotsRows(b)
		var out []string
		for _, r := range b.rows {
			out = append(out, r.lines...)
		}
		return ansi.Strip(strings.Join(out, "\n"))
	}
	m.SlotsScript = "slots.ts"
	if s := snapshot(); s != "" {
		t.Errorf("before a read: %q", s)
	}
	f := &fakeSlots{statusErr: errors.New("slots: no status"), orderErr: errors.New("work-order: no order")}
	withSlots(t, m, f)
	if s := snapshot(); !strings.Contains(s, "slots: no status") || !strings.Contains(s, "work-order: no order") || strings.Contains(s, "specs") {
		t.Errorf("errors: %q", s)
	}
	f.status, f.statusErr = strings.Replace(statusJSON, `{"limit":20}`, `{"used":14,"limit":20}`, 1), nil
	withSlots(t, m, f)
	if s := snapshot(); !strings.Contains(s, "unfinished specs: 14/20") {
		t.Errorf("unfinished: %q", s)
	}
}

// On a line that waits on you, that comes before the order's reason.
func TestOrderReasonAfterWhatWaitsOnYou(t *testing.T) {
	m := boardModel(t)
	m.Update(tea.WindowSizeMsg{Width: 200, Height: 80})
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "you: ask", What: "#4000 merge it?"}}
	withSlots(t, m, &fakeSlots{status: statusJSON, order: `{"order":[{"number":4000,"reason":"REASON"}]}`})
	full := iText(t, m, 4000)
	var snap string
	for _, l := range section(m.ovRows(snapshotWidth, true), "Priority board") {
		if strings.Contains(l, "#4000") {
			snap = l
		}
	}
	for _, got := range []string{full, snap} {
		if i, j := strings.Index(got, "merge it?"), strings.Index(got, "REASON"); i < 0 || j < i {
			t.Errorf("reason missing or first: %q", got)
		}
	}
}

// A ready item nobody has started says which full slot it waits for; a spec
// (it has tickets) needs a spec slot, a ticket of its own only an agent slot.
func TestPlaceSaysWhichSlotIsMissing(t *testing.T) {
	m := boardModel(t)
	f := &fakeSlots{order: `{"order":[{"number":10,"tickets":2,"approved":true,"reason":"Urgent"},{"number":11,"tickets":0,"approved":true,"reason":"Urgent"},{"number":12,"tickets":2,"started":true,"approved":true,"reason":"Urgent"}],"waiting":[{"number":13,"tickets":2,"reason":"labelled on-hold"}]}`}
	for _, c := range []struct {
		status       string
		spec, ticket string
	}{
		{`{"spec":{"used":8,"total":8},"agent":{"used":3,"total":12}}`, "no free spec slot (8/8) · Urgent", "Urgent"},
		{`{"spec":{"used":2,"total":8},"agent":{"used":12,"total":12}}`, "no free agent slot (12/12) · Urgent", "no free agent slot (12/12) · Urgent"},
		{`{"spec":{"used":8,"total":8},"agent":{"used":12,"total":12}}`, "no free spec slot (8/8) · no free agent slot (12/12) · Urgent", "no free agent slot (12/12) · Urgent"},
	} {
		f.status = c.status
		withSlots(t, m, f)
		p := m.places()
		for n, want := range map[int]string{10: c.spec, 11: c.ticket, 12: "Urgent", 13: "labelled on-hold"} {
			if p[n].reason != want {
				t.Errorf("#%d with %s: %q, want %q", n, c.status, p[n].reason, want)
			}
		}
	}
}

// The stall report counts what noFreeSlot lets start: full spec slots hold
// back specs, not tickets of their own.
func TestReadyToStartNeedsOnlyTheSlotsEachItemNeeds(t *testing.T) {
	m := boardModel(t)
	f := &fakeSlots{order: `{"order":[{"number":10,"tickets":2,"approved":true,"reason":"Urgent"},{"number":11,"tickets":0,"approved":true,"reason":"Urgent"},{"number":12,"tickets":0,"started":true,"approved":true,"reason":"Urgent"}]}`}
	for status, want := range map[string]int{
		`{"spec":{"used":2,"total":8},"agent":{"used":3,"total":12}}`:  2,
		`{"spec":{"used":8,"total":8},"agent":{"used":3,"total":12}}`:  1,
		`{"spec":{"used":2,"total":8},"agent":{"used":12,"total":12}}`: 0,
	} {
		f.status = status
		withSlots(t, m, f)
		if n, known := m.readyToStart(); !known || n != want {
			t.Errorf("%s: %d %v, want %d", status, n, known, want)
		}
	}
}

// A ready item that waits for a slot shows ◷ for its place; those after it
// keep the number the order gives them.
func TestReadyItemWaitingForASlotHasNoPlaceNumber(t *testing.T) {
	m := boardModel(t)
	f := &fakeSlots{
		status: `{"spec":{"used":8,"total":8},"agent":{"used":3,"total":12}}`,
		order:  `{"order":[{"number":4200,"tickets":2,"reason":"Urgent"},{"number":4100,"tickets":0,"reason":"Urgent"}]}`,
	}
	withSlots(t, m, f)
	p := m.places()
	if p[4200].n != 0 || p[4200].rank != 0 || p[4100].n != 2 {
		t.Errorf("places %+v %+v", p[4200], p[4100])
	}
	m.ovRebuild()
	for _, r := range section(m.ovRows(160, false), "Priority board") {
		if strings.Contains(r, "#4200") && !strings.HasPrefix(strings.TrimLeft(r, " ▶"), "◷") {
			t.Errorf("waiting for a slot: %q", r)
		}
	}
}

// The dispatcher claims the slot and starts the session before GitHub has a
// branch: an item with a live session is started, so it waits for no slot and
// is not ready to start.
func TestItemWithALiveSessionWaitsForNoSlot(t *testing.T) {
	m := boardModel(t)
	f := &fakeSlots{order: `{"order":[{"number":3174,"tickets":2,"approved":true,"reason":"Urgent"},{"number":3117,"tickets":0,"approved":true,"reason":"Urgent"},{"number":3068,"tickets":0,"approved":true,"reason":"Urgent"},{"number":4200,"tickets":2,"approved":true,"reason":"Urgent"}]}`}
	f.status = `{"spec":{"used":8,"total":8},"agent":{"used":12,"total":12}}`
	withSlots(t, m, f)
	p := m.places()
	// #3068's session has finished; only its tab is still open.
	for n, want := range map[int]string{3174: "Urgent", 3117: "Urgent", 3068: "no free agent slot (12/12) · Urgent", 4200: "no free spec slot (8/8) · no free agent slot (12/12) · Urgent"} {
		if p[n].reason != want {
			t.Errorf("#%d: %q, want %q", n, p[n].reason, want)
		}
	}
	if p[3174].n != 1 {
		t.Errorf("#3174 keeps its number: %+v", p[3174])
	}
	f.status = `{"spec":{"used":2,"total":8},"agent":{"used":3,"total":12}}`
	withSlots(t, m, f)
	if n, known := m.readyToStart(); !known || n != 2 {
		t.Errorf("ready to start: %d %v, want 2", n, known)
	}
}

// A session on another machine is live though it has no tab here; a tab whose
// agent is gone is not, so its item is still ready to start.
func TestLiveSessionNeedsAnAgentOrAnotherMachine(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "spec4300-owner", Machine: "far", Role: "implementation", Issue: 4300})
	f := &fakeSlots{
		status: `{"spec":{"used":2,"total":8},"agent":{"used":3,"total":12}}`,
		order:  `{"order":[{"number":3174,"tickets":2,"approved":true,"reason":"Urgent"},{"number":4300,"tickets":2,"approved":true,"reason":"Urgent"}]}`,
	}
	withSlots(t, m, f)
	if live := m.liveIssues(); !live[3174] || !live[4300] {
		t.Fatalf("live: %v, want #3174 and #4300", live)
	}
	m.ov.tabs[""][2].Agents = nil // #3174's tab, its agent gone
	if live := m.liveIssues(); live[3174] || !live[4300] {
		t.Errorf("live with #3174's agent gone: %v, want only #4300 of the two", live)
	}
	if n, known := m.readyToStart(); !known || n != 1 {
		t.Errorf("ready to start: %d %v, want 1", n, known)
	}
}

// The board reads a sub-issue off the project without its Priority: it gets
// the order's. One on the project keeps its own, also when it has none.
func TestSubIssueOffTheProjectGetsTheOrdersPriority(t *testing.T) {
	high := "High"
	m := &Model{}
	m.ov.order = &workOrder{Order: []orderItem{{Number: 2, Priority: &high}, {Number: 3, Priority: &high}, {Number: 4, Priority: &high}}}
	board := []forge.Issue{{Number: 1, Open: true}, {Number: 2, Parent: 1, Open: true, OffBoard: true}, {Number: 3, Parent: 1, Priority: "Low", Open: true}, {Number: 4, Parent: 1, Open: true}}
	m.ov.board = board
	var got []string
	for _, i := range m.withOrdered(board) {
		got = append(got, i.Priority)
	}
	if want := []string{"", "High", "Low", ""}; !slices.Equal(got, want) {
		t.Errorf("priorities = %q, want %q", got, want)
	}
	if board[1].Priority != "" {
		t.Error("the board as read was changed")
	}
}
