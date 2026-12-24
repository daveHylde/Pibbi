package dash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

var cmdNow = time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)

// cmdHerdr is a repo workspace of tabs, each with one agent pane whose screen
// is screens[label]; fail is a call prefix that fails.
type cmdHerdr struct {
	fail    string
	screens map[string]string
}

const openDialog = "Pick one\n ↑↓ navigate  enter select  esc cancel\n"

func (h cmdHerdr) run(_ context.Context, args ...string) ([]byte, error) {
	j := strings.Join(args, " ")
	if h.fail != "" && strings.HasPrefix(j, h.fail) {
		return nil, errors.New("no herdr server")
	}
	switch {
	case j == "agent list":
		return []byte(`{"result":{"agents":[{"name":"herr-nilsson-r","tab_id":"w:nils","workspace_id":"w"}]}}`), nil
	case j == "tab list --workspace w":
		return []byte(`{"result":{"tabs":[` +
			`{"tab_id":"w:nils","label":"[1] herr-nilsson-r","agent_status":"working"},` +
			`{"tab_id":"w:busy","label":"[2] busy","agent_status":"working"},` +
			`{"tab_id":"w:ask","label":"[3] ask","agent_status":"working"},` +
			`{"tab_id":"w:stuck","label":"[4] stuck","agent_status":"blocked"},` +
			`{"tab_id":"w:wiz","label":"[5] wizard:keys","agent_status":"working"}]}}`), nil
	case j == "tab list":
		return []byte(`{"result":{"tabs":[]}}`), nil
	case j == "pane list":
		var panes []string
		for _, id := range []string{"nils", "busy", "ask", "stuck", "wiz"} {
			panes = append(panes, fmt.Sprintf(`{"pane_id":"p:%s","tab_id":"w:%s","agent":"pi"}`, id, id))
		}
		return []byte(`{"result":{"panes":[` + strings.Join(panes, ",") + `]}}`), nil
	case strings.HasPrefix(j, "pane read p:"):
		return []byte(h.screens[strings.TrimPrefix(args[2], "p:")]), nil
	}
	return []byte(`{}`), nil
}

// board runs tingfinn's board commands on a decisions file in a temp dir.
type board struct {
	t    *testing.T
	path string
	c    Commands
}

func newBoard(t *testing.T, h cmdHerdr) board {
	t.Helper()
	if h.screens == nil {
		h.screens = map[string]string{"ask": openDialog}
	}
	return board{t: t, path: filepath.Join(t.TempDir(), "o_r.decisions.json"),
		c: Commands{Herdr: nilsson.Herdr{Run: h.run}, Now: func() time.Time { return cmdNow },
			Repo: func(context.Context) (string, error) { return "o/r", nil }}}
}

func (b board) run(args ...string) error {
	_, err := b.c.Run(context.Background(), append(args, "--decisions", b.path))
	return err
}

func (b board) ok(args ...string) {
	b.t.Helper()
	if err := b.run(args...); err != nil {
		b.t.Fatalf("%q: %v", args, err)
	}
}

// refused asserts args fail naming why and leave the file as it was.
func (b board) refused(why string, args ...string) {
	b.t.Helper()
	before, _ := os.ReadFile(b.path)
	if err := b.run(args...); err == nil || !strings.Contains(err.Error(), why) {
		b.t.Fatalf("%q: err = %v, want %q", args, err, why)
	}
	if after, _ := os.ReadFile(b.path); string(after) != string(before) {
		b.t.Fatalf("%q was refused but changed the file:\n%s", args, after)
	}
}

func (b board) doc() nilsson.Doc {
	b.t.Helper()
	d, err := nilsson.LoadBoard(b.path, "")
	if err != nil {
		b.t.Fatal(err)
	}
	return d
}

func (b board) actions() string {
	var out []string
	for _, w := range b.doc().Waiting {
		out = append(out, w.Action)
	}
	return strings.Join(out, ",")
}

func TestWaitingAddRefusesWhatTheUserCannotActOn(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.refused("its tab does not exist", "waiting", "add", "--tab", "nowhere", "--action", "Answer")
	b.refused("no question or prompt is open in its tab", "waiting", "add", "--tab", "busy", "--action", "Answer")
	b.refused("--tab", "waiting", "add", "--action", "Answer")
	b.refused("--action or --what", "waiting", "add", "--tab", "ask")
	b.refused("urgency", "waiting", "add", "--tab", "ask", "--action", "Answer", "--urgency", "purple")
	for _, fail := range []string{"agent list", "tab list", "pane list", "pane read"} {
		down := newBoard(t, cmdHerdr{fail: fail})
		tab := "ask"
		if fail == "tab list" {
			tab = "elsewhere"
		}
		down.refused("herdr could not", "waiting", "add", "--tab", tab, "--action", "Answer")
	}
}

// No question for the user sits in herr-nilsson's own tab, a dialog open in it
// or not.
func TestWaitingAddRefusesHerrNilssonsOwnTab(t *testing.T) {
	for _, screen := range []string{"", openDialog} {
		b := newBoard(t, cmdHerdr{screens: map[string]string{"herr-nilsson-r": screen}})
		b.refused("it is herr-nilsson's own tab: the question opens in the tab of the session that owns the work",
			"waiting", "add", "--tab", "[1] herr-nilsson-r", "--action", "Answer")
	}
}

func TestWaitingAddTakesATabWithSomethingForTheUser(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	// A dialog, a blocked agent and a wizard tab.
	for i, tab := range []string{"ask", "stuck", "wizard:keys"} {
		b.ok("waiting", "add", "--tab", tab, "--action", fmt.Sprintf("a%d", i))
	}
	b.ok("waiting", "add", "--tab", "[3] ask", "--action", "first", "--at", "1", "--urgency", "red", "--issue", "7",
		"--unblocks", "spec7-owner", "--what", "approve the schema", "--pr", "43", "--mail", "spec7 schema")
	if got := b.actions(); got != "first,a0,a1,a2" {
		t.Fatalf("waiting = %s", got)
	}
	d := b.doc()
	w := d.Waiting[0]
	want := nilsson.Waiting{Tab: "ask", Action: "first", What: "approve the schema", Urgency: "red", Issue: 7, Unblocks: "spec7-owner", PR: 43, Mail: "spec7 schema", Since: cmdNow}
	if w != want {
		t.Fatalf("item = %+v, want %+v", w, want)
	}
	if d.Repo != "o/r" || !d.Waiting[1].Since.Equal(cmdNow) {
		t.Fatalf("repo %q, since %v", d.Repo, d.Waiting[1].Since)
	}
	b.refused("already on Waiting on you", "waiting", "add", "--tab", "ask", "--action", "a0")
}

func TestWaitingDoneAndMoveKeepWhatTheyDoNotKnow(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	seed := `{"version":1,"repo":"o/r","mine":{"a":"<b>"},"waiting":[` +
		`{"tab":"ask","action":"A","issue":1,"extra":true},{"tab":"ask","action":"B","issue":2},{"tab":"stuck","action":"C","issue":3}]}`
	if err := os.WriteFile(b.path, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}
	b.refused("2 items match", "waiting", "done", "--tab", "ask")
	b.refused("no item on Waiting on you", "waiting", "done", "--action", "Z")
	b.refused("name the item", "waiting", "done")
	b.refused("--to, --urgency or --production-incident", "waiting", "move", "--action", "C")
	b.ok("waiting", "move", "--issue", "3", "--to", "1", "--urgency", "yellow")
	b.ok("waiting", "move", "--action", "A", "--to", "9")
	if got := b.actions(); got != "C,B,A" || b.doc().Waiting[0].Urgency != "yellow" {
		t.Fatalf("waiting = %s", got)
	}
	b.ok("waiting", "done", "--tab", "ask", "--action", "B")
	if got := b.actions(); got != "C,A" {
		t.Fatalf("waiting = %s", got)
	}
	out, _ := os.ReadFile(b.path)
	for _, keep := range []string{`"mine": {`, `"a": "<b>"`, `"extra": true`} {
		if !strings.Contains(string(out), keep) {
			t.Errorf("%s lost:\n%s", keep, out)
		}
	}
}

func TestUpcomingAdoptedYoursAndSettings(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.ok("upcoming", "add", "--what", "wizard: stripe", "--issue", "52", "--also", "53", "--short", "Stripe keys",
		"--waits-for", "#7 merged", "--after", "7:merge", "--gate", "billing window", "--lane", "payments")
	b.ok("upcoming", "add", "--what", "wizard: dns")
	b.refused("already on upcoming", "upcoming", "add", "--what", "other", "--issue", "52")
	b.refused("<issue>:merge or <issue>:apply", "upcoming", "add", "--what", "x", "--after", "7")
	u := b.doc().Upcoming[0]
	if u.Issue != 52 || u.Also[0] != 53 || u.After[0] != (nilsson.After{Issue: 7, On: "merge"}) || u.Gate != "billing window" || u.Lane != "payments" || u.WaitsFor != "#7 merged" {
		t.Fatalf("upcoming = %+v", u)
	}
	b.ok("upcoming", "drop", "--issue", "52")
	b.ok("upcoming", "drop", "--what", "wizard: dns")
	b.refused("name the item", "upcoming", "drop")

	b.ok("adopted", "add", "--name", "kid-a", "--tab", "kid-a", "--issue", "5", "--pr", "43", "--title", "Dashboard")
	b.refused("already on adopted", "adopted", "add", "--name", "kid-a")
	if k := b.doc().Kids; len(k) != 1 || k[0].Inbox != "kid-a" || k[0].PR != 43 {
		t.Fatalf("adopted = %+v", k)
	}
	b.ok("adopted", "drop", "--name", "kid-a")
	b.ok("yours", "add", "--label", "notes")
	b.ok("yours", "add", "--label", "shell")
	b.ok("yours", "drop", "--label", "Notes")

	b.ok("set", "--goal", "ship it", "--merge-mode", "safe-only")
	b.refused("all, safe-only or none", "set", "--merge-mode", "maybe")
	b.refused("nothing to set", "set")
	b.ok("set", "--priority-at", "9:30")
	for _, bad := range []string{"25:00", "soon"} {
		b.refused("--priority-at is HH:MM", "set", "--priority-at", bad)
	}
	if raw, err := os.ReadFile(b.path); err != nil || !strings.Contains(string(raw), `"priority_at": "09:30"`) {
		t.Fatalf("priority_at: %v %s", err, raw)
	}
	d := b.doc()
	if len(d.Kids) != 0 || len(d.Upcoming) != 0 || strings.Join(d.Yours, ",") != "shell" ||
		d.Goal != "ship it" || d.MergeMode != (nilsson.MergeMode{Mode: "safe-only", SetAt: "2026-12-22"}) {
		t.Fatalf("doc = %+v", d)
	}
}

// Entries written before #410 keep their text in "item", not "what".
func TestUpcomingDropFindsEntriesWrittenBeforeWhat(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	if err := os.WriteFile(b.path, []byte(`{"version":1,"repo":"o/r","upcoming":[
		{"item":"old bare"},
		{"item":"old with issue","issue":7},
		{"item":"other old","issue":8},
		{"what":"new","item":"leftover"},
		{"what":"new two"},
		{"item":"kept","issue":9}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	b.refused(`"old with issue" is already on upcoming`, "upcoming", "add", "--what", "x", "--issue", "7")
	b.refused(`"old bare" is already on upcoming`, "upcoming", "add", "--what", "old bare")
	b.refused("no item on upcoming matches", "upcoming", "drop", "--what", "nothing")
	b.refused("no item on upcoming matches", "upcoming", "drop", "--what", "leftover")
	b.ok("upcoming", "drop", "--what", "old bare")
	b.ok("upcoming", "drop", "--what", "old with issue")
	b.ok("upcoming", "drop", "--issue", "8")
	b.ok("upcoming", "drop", "--what", "new")
	b.ok("upcoming", "drop", "--what", "new two")
	raw, err := os.ReadFile(b.path)
	if err != nil {
		t.Fatal(err)
	}
	var d struct{ Upcoming []map[string]any }
	if err := json.Unmarshal(raw, &d); err != nil {
		t.Fatal(err)
	}
	if want := []map[string]any{{"item": "kept", "issue": 9.0}}; !reflect.DeepEqual(d.Upcoming, want) {
		t.Fatalf("upcoming = %v", d.Upcoming)
	}
}

func TestCommandsRefuseBadInput(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.refused("usage", "plan", "add", "--item", "a (#1)")
	b.refused("flag provided but not defined", "set", "--sessions-max", "3")
	b.refused("usage", "upcoming", "shuffle")
	b.refused("flag provided but not defined", "upcoming", "add", "--nope")
	b.refused("unexpected", "upcoming", "add", "stray")
	if _, err := b.c.Run(context.Background(), []string{"yours", "add", "--label", "x"}); err == nil || !strings.Contains(err.Error(), "--decisions") {
		t.Fatalf("no --decisions: %v", err)
	}
	if err := os.WriteFile(b.path, []byte(`{"version":2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	b.refused("schema version 2", "yours", "add", "--label", "x")
	for name, want := range map[string]bool{"waiting": true, "set": true, "snapshot": false, "--repo": false} {
		if IsCommand(name) != want {
			t.Errorf("IsCommand(%q) = %v", name, !want)
		}
	}
}

func TestTwoWritersAtOnceBothKeepTheirChanges(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	var wg sync.WaitGroup
	const n = 20
	for i := range n {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if err := b.run("upcoming", "add", "--what", fmt.Sprintf("item %d", i+1)); err != nil {
				t.Error(err)
			}
		}()
		go func() { // tingfinn's t key
			defer wg.Done()
			if err := nilsson.SetMergeMode(b.path, "o/r", "all", cmdNow); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	d := b.doc()
	if len(d.Upcoming) != n || d.MergeMode.Mode != "all" {
		t.Fatalf("upcoming %d of %d, mode %q", len(d.Upcoming), n, d.MergeMode.Mode)
	}
	var raw map[string]any
	out, _ := os.ReadFile(b.path)
	if err := json.Unmarshal(out, &raw); err != nil {
		t.Fatal(err)
	}
}

func TestCommandsRefuseWhatTheyCannotRead(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	if err := os.WriteFile(b.path, []byte(`{"version":1,"repo":"o/r","upcoming":{}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	b.refused("upcoming:", "upcoming", "add", "--what", "a")
	b.refused("upcoming:", "upcoming", "drop", "--issue", "1")
	b.refused("needs --what", "upcoming", "add")
	b.refused("--also is an issue number", "upcoming", "add", "--what", "x", "--also", "y")
	b.refused("needs --name", "adopted", "add")
	b.refused("needs --label", "yours", "add")
	b.refused("no item on adopted", "adopted", "drop", "--name", "nobody")
	b.refused("urgency is", "waiting", "move", "--action", "a", "--urgency", "blue")

	fresh := newBoard(t, cmdHerdr{})
	fresh.c.Repo = func(context.Context) (string, error) { return "", errors.New("not a repository") }
	fresh.refused("pass --repo", "yours", "add", "--label", "x")
}

func TestWaitingAddRefusesWhenOtherWorkspacesCannotBeRead(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	run := b.c.Herdr.Run
	b.c.Herdr.Run = func(cx context.Context, args ...string) ([]byte, error) {
		if strings.Join(args, " ") == "tab list" {
			return nil, errors.New("no herdr server")
		}
		return run(cx, args...)
	}
	b.refused("its tab list", "waiting", "add", "--tab", "elsewhere", "--action", "a")
}

func TestAnUrgencyAloneKeepsThePlaceAndADropPassesOthers(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.ok("waiting", "add", "--tab", "ask", "--action", "A")
	b.ok("waiting", "add", "--tab", "ask", "--action", "B")
	b.ok("waiting", "move", "--action", "B", "--urgency", "red")
	if got := b.actions(); got != "A,B" {
		t.Fatalf("waiting = %s", got)
	}
	b.ok("adopted", "add", "--name", "kid-a")
	b.ok("adopted", "add", "--name", "kid-b")
	b.ok("adopted", "drop", "--name", "kid-b")
}

// Spec #585: the production incident mark is set by add and move, taken off by
// move, and kept by every change that does not name it.
func TestWaitingProductionIncidentMark(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	marked := func() string {
		var out []string
		for _, w := range b.doc().Waiting {
			if w.ProductionIncident {
				out = append(out, w.Action)
			}
		}
		return strings.Join(out, ",")
	}
	b.ok("waiting", "add", "--tab", "ask", "--action", "A", "--production-incident")
	b.ok("waiting", "add", "--tab", "ask", "--action", "B")
	b.ok("waiting", "add", "--tab", "ask", "--action", "C")
	if got := marked(); got != "A" {
		t.Fatalf("marked = %q after add", got)
	}
	b.ok("waiting", "move", "--action", "B", "--production-incident")
	b.ok("waiting", "move", "--action", "A", "--to", "3")
	b.ok("waiting", "move", "--action", "B", "--urgency", "red")
	b.ok("waiting", "done", "--action", "C")
	b.ok("set", "--goal", "ship")
	if got := marked(); got != "B,A" {
		t.Fatalf("marked = %q after other changes", got)
	}
	b.ok("waiting", "move", "--action", "B", "--production-incident=false")
	if got := marked(); got != "A" {
		t.Fatalf("marked = %q after taking it off", got)
	}
	b.refused("invalid boolean value", "waiting", "move", "--action", "A", "--production-incident=maybe")
	if out, _ := os.ReadFile(b.path); strings.Count(string(out), "production_incident") != 1 {
		t.Errorf("an unmarked item carries no field:\n%s", out)
	}
}
