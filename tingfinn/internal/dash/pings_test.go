package dash

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// pingBoard is a board with a fake herdr and clock, whose decisions file the
// test rewrites.
type pingBoard struct {
	t   *testing.T
	m   *Model
	h   *fakeHerdr
	now time.Time
}

func newPingBoard(t *testing.T, waiting ...nilsson.Waiting) *pingBoard {
	t.Helper()
	m, _, h := overviewTest(t)
	b := &pingBoard{t: t, m: m, h: h, now: time.Now()}
	m.now = func() time.Time { return b.now }
	b.list(waiting...)
	return b
}

// list makes waiting the decisions file's Waiting on you.
func (b *pingBoard) list(waiting ...nilsson.Waiting) {
	b.t.Helper()
	data, err := json.Marshal(map[string]any{"version": 1, "repo": "o/r", "waiting": waiting})
	if err != nil {
		b.t.Fatal(err)
	}
	if err := os.WriteFile(b.m.ov.decisions, data, 0o644); err != nil {
		b.t.Fatal(err)
	}
	b.m.ovFiles(true)
	b.m.ovRebuild()
}

// after moves the clock on by d and lets the board ping what is due.
func (b *pingBoard) after(d time.Duration) {
	b.t.Helper()
	b.now = b.now.Add(d)
	drive(b.t, b.m, b.m.pingCmd())
}

// restart is a new board on the same files, herdr and clock.
func (b *pingBoard) restart() {
	b.t.Helper()
	old := b.m
	m := New(old.c, "o/r", old.ov.decisions, old.ov.sessions)
	m.herdr, m.now = old.herdr, old.now
	m.Update(tea.WindowSizeMsg{Width: 120, Height: 60})
	drive(b.t, m, m.Init())
	b.m = m
}

// notes is the notifications herdr showed since the last call.
func (b *pingBoard) notes() []string {
	b.h.mu.Lock()
	defer b.h.mu.Unlock()
	var out, rest []string
	for _, c := range b.h.calls {
		if s, ok := strings.CutPrefix(c, "notification show "); ok {
			out = append(out, strings.TrimSuffix(s, " --sound request"))
			continue
		}
		rest = append(rest, c)
	}
	b.h.calls = rest
	return out
}

func (b *pingBoard) want(notes ...string) {
	b.t.Helper()
	got := b.notes()
	if strings.Join(got, "\n") != strings.Join(notes, "\n") {
		b.t.Errorf("notifications = %q, want %q", got, notes)
	}
}

var (
	schema = nilsson.Waiting{Action: "Approve the schema", Tab: "kid-a"}
	login  = nilsson.Waiting{Action: "Run the login wizard", Tab: "kid-a"}
)

const (
	schemaPing = "herr-nilsson-r: waiting on you --body Approve the schema · tab [2] kid-a"
	bothPing   = "herr-nilsson-r: 2 things wait on you --body Approve the schema · tab [2] kid-a; Run the login wizard · tab [2] kid-a"
)

// Spec #408: a new item gives one notification naming its action and tab, and
// items arriving within 2 minutes share it.
func TestPingNewItem(t *testing.T) {
	b := newPingBoard(t)
	b.after(0)
	b.list(schema)
	b.after(time.Second)
	b.want()
	b.after(2 * time.Minute)
	b.want(schemaPing)
	b.after(time.Minute)
	b.want()
}

func TestPingItemsWithinTwoMinutesShareOne(t *testing.T) {
	b := newPingBoard(t, schema)
	b.after(0)
	b.list(schema, login)
	b.after(90 * time.Second)
	b.want()
	b.after(30 * time.Second)
	b.want(bothPing)
	b.after(5 * time.Minute)
	b.want()
}

// The first start has no ping file: what already waits is pinged, in one.
func TestPingFirstStartSharesOne(t *testing.T) {
	old := schema
	old.Since = time.Now().Add(-48 * time.Hour)
	b := newPingBoard(t, old, login)
	b.after(0)
	b.after(2 * time.Minute)
	b.want(bothPing)
}

// The top item reminds every 15 minutes when red, else every 2 hours, and the
// reminder names only it.
func TestPingRemindsByUrgency(t *testing.T) {
	for urgency, every := range map[string]time.Duration{"red": 15 * time.Minute, "yellow": 2 * time.Hour, "": 2 * time.Hour} {
		top := schema
		top.Urgency = urgency
		b := newPingBoard(t, top, login)
		b.after(0)
		b.after(2 * time.Minute)
		b.want(bothPing)
		b.after(every - time.Second)
		b.want()
		b.after(time.Second)
		b.want("herr-nilsson-r: still waiting on you --body Approve the schema · tab [2] kid-a")
	}
}

func TestPingRemindOffStillPingsNewItems(t *testing.T) {
	b := newPingBoard(t, schema)
	b.m.Remind = 0
	b.after(0)
	b.after(2 * time.Minute)
	b.want(schemaPing)
	b.after(24 * time.Hour)
	b.want()
}

// A restart neither repeats nor silences a reminder.
func TestPingScheduleSurvivesRestart(t *testing.T) {
	b := newPingBoard(t, schema)
	b.after(0)
	b.after(2 * time.Minute)
	b.want(schemaPing)
	b.restart()
	b.after(time.Hour)
	b.after(5 * time.Minute)
	b.want()
	b.after(55 * time.Minute)
	b.want("herr-nilsson-r: still waiting on you --body Approve the schema · tab [2] kid-a")
}

// A failed notification is not recorded as sent, across a restart too.
func TestPingFailedIsNotRecorded(t *testing.T) {
	b := newPingBoard(t, schema)
	b.h.fail = "notification show"
	b.after(0)
	b.after(2 * time.Minute)
	b.notes()
	b.after(time.Second)
	b.want() // not retried every tick
	if !b.m.statusErr {
		t.Errorf("status = %q, want the failure", b.m.status)
	}
	b.restart()
	b.h.fail = ""
	b.after(time.Minute)
	b.want(schemaPing)
}

// An item that leaves the list and later returns is new again.
func TestPingReturningItemIsNew(t *testing.T) {
	b := newPingBoard(t, schema)
	b.after(0)
	b.after(2 * time.Minute)
	b.want(schemaPing)
	b.list()
	b.after(time.Minute)
	b.list(schema)
	b.after(time.Minute)
	b.after(2 * time.Minute)
	b.want(schemaPing)
}

// A decisions file that cannot be read for a moment forgets nothing.
func TestPingUnreadableFileForgetsNothing(t *testing.T) {
	b := newPingBoard(t, schema)
	b.after(0)
	b.after(2 * time.Minute)
	b.want(schemaPing)
	if err := os.WriteFile(b.m.ov.decisions, []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	b.m.ovFiles(true)
	b.after(time.Minute)
	b.list(schema)
	b.after(3 * time.Minute)
	b.want()
}

// An item that is not ready is not pinged until it is.
func TestPingSkipsAnItemNotReady(t *testing.T) {
	bare := nilsson.Waiting{Action: "Bare"}
	b := newPingBoard(t, bare, schema)
	b.after(0)
	b.after(2 * time.Minute)
	b.want(schemaPing)
}

// A blocked agent herr-nilsson has not listed yet is pinged once, also after he
// lists it.
func TestPingUnrankedThenListedIsOnePing(t *testing.T) {
	b := newPingBoard(t)
	b.m.ov.tabs[""][1].Status = "blocked"
	b.after(0)
	b.after(2 * time.Minute)
	b.want("herr-nilsson-r: waiting on you --body kid-a is blocked, waits on you · tab [2] kid-a")
	b.list(schema)
	b.after(3 * time.Minute)
	b.want()
}

// The ping times are beside the decisions file, one file per concern.
func TestPingFileBesideDecisions(t *testing.T) {
	for in, want := range map[string]string{
		"/x/o_r.decisions.json": "/x/o_r.pings.json",
		"/x/board.json":         "/x/board.pings.json",
		"":                      "",
	} {
		if got := sidePath(in, ".pings.json"); got != want {
			t.Errorf("sidePath(%q) = %q, want %q", in, got, want)
		}
	}
}

// Every item shows how long it has waited: from herr-nilsson's start time,
// else from when the board first saw it, which a restart keeps.
func TestPingItemShowsItsWait(t *testing.T) {
	given := login
	given.Since = time.Now().Add(-48 * time.Hour)
	b := newPingBoard(t, schema, given)
	b.now = time.Now().Add(-3 * time.Hour)
	b.after(0)
	b.restart()
	b.m.ovRebuild()
	for _, want := range []string{"waited 3h", "waited 2d"} {
		found := false
		for i, r := range b.m.rows {
			if r.wait == nil {
				continue
			}
			b.m.cur = i
			key(t, b.m, "i")
			found = found || strings.Contains(strings.Join(strings.Fields(screenText(b.m)), " "), want)
			key(t, b.m, "i")
		}
		if !found {
			t.Errorf("no item's full text says %q:\n%s", want, screenText(b.m))
		}
	}
	sm := New(b.m.c, "o/r", b.m.ov.decisions, b.m.ov.sessions)
	sm.herdr = b.m.herdr
	snap := sm.Snapshot()
	for _, want := range []string{"tab [2] kid-a · task #5 · waited 3h", "tab [2] kid-a · task #5 · waited 2d"} {
		if !strings.Contains(snap, want) {
			t.Errorf("snapshot misses %q:\n%s", want, snap)
		}
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(b.m.ov.decisions), "o_r.pings.json")); err != nil {
		t.Errorf("no ping file beside the decisions file: %v", err)
	}
}

// A ping file that cannot be read or written is told on the status line, and
// what waits is still pinged.
func TestPingFileUnusable(t *testing.T) {
	b := newPingBoard(t, schema)
	if err := os.Mkdir(sidePath(b.m.ov.decisions, ".pings.json"), 0o755); err != nil {
		t.Fatal(err)
	}
	b.after(0)
	if !strings.Contains(b.m.status, "ping file: ") {
		t.Errorf("status after a failed write = %q", b.m.status)
	}
	b.after(2 * time.Minute)
	b.want(schemaPing)
	b.restart()
	b.m.status = ""
	b.m.pings = pings{}
	b.after(0)
	if !strings.Contains(b.m.status, "ping file: ") {
		t.Errorf("status after a failed read = %q", b.m.status)
	}
}

// Without a decisions file there is no ping file: the memory lasts as long as
// the board.
func TestPingWithoutDecisionsFile(t *testing.T) {
	b := newPingBoard(t)
	b.m.ov.decisions = ""
	b.m.ovFiles(true)
	b.m.ov.tabs[""][1].Status = "blocked"
	b.after(0)
	b.after(2 * time.Minute)
	b.want("herr-nilsson-r: waiting on you --body kid-a is blocked, waits on you · tab [2] kid-a")
	b.after(time.Minute)
	b.want()
}

// A restart does not forget what waits on a machine whose tabs are not read yet.
func TestPingUnreadMachineIsKept(t *testing.T) {
	b := newPingBoard(t)
	far := []nilsson.Tab{{ID: "b:t1", Pos: 1, Label: "far", Status: "blocked"}}
	b.m.ov.tabs["box"] = far
	b.after(0)
	b.after(2 * time.Minute)
	b.want("herr-nilsson-r: waiting on you --body blocked, waits on you · tab box [1] far")
	b.restart()
	b.after(time.Minute)
	b.m.ov.tabs["box"] = far
	b.after(3 * time.Minute)
	b.want()
}

// The open card of a proposed spec is its own ping (herdr's): tingfinn adds none (#686).
func TestPingNotAboutAProposal(t *testing.T) {
	b := newPingBoard(t)
	kid := func(extra string) {
		b.t.Helper()
		body := `{"version":1,"repo":"o/r","kids":[{"name":"kid-a","role":"implementation","issue":5,"state":"working","tab":"kid-a"` + extra + `}]}`
		if err := os.WriteFile(b.m.ov.sessions, []byte(body), 0o644); err != nil {
			b.t.Fatal(err)
		}
		b.list(nilsson.Waiting{Tab: "kid-a", What: "build #5?", Issue: 5})
	}
	kid(`,"proposal":true`)
	b.after(0)
	b.after(3 * time.Minute)
	b.after(3 * time.Hour)
	b.want()
	kid("")
	b.after(3 * time.Minute)
	b.after(3 * time.Hour)
	if len(b.notes()) == 0 {
		t.Error("an ordinary session's wait is not pinged")
	}
}
