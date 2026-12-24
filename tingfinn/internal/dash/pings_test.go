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

// quiet makes value, as JSON, the settings file's pibbi.quietHours; the file is
// the test's own (newPingBoard's PI_CODING_AGENT_DIR).
func (b *pingBoard) quiet(value string) {
	b.t.Helper()
	b.settings(`{"pibbi":{"quietHours":` + value + `}}`)
}

func (b *pingBoard) settings(content string) {
	b.t.Helper()
	if err := os.WriteFile(filepath.Join(agentDir(), "settings.json"), []byte(content), 0o644); err != nil {
		b.t.Fatal(err)
	}
}

// at moves the clock to the machine's wall time clock (15:04:05) on day of
// January 2026, and lets the board ping what is due.
func (b *pingBoard) at(day int, clock string) {
	b.t.Helper()
	c, err := time.Parse(time.TimeOnly, clock)
	if err != nil {
		b.t.Fatal(err)
	}
	b.now = time.Date(2026, time.January, day, c.Hour(), c.Minute(), c.Second(), 0, time.Local)
	b.after(0)
}

// Spec #585: nothing from the start of quiet hours to their end, across
// midnight; then one ping with all that waits, the evening's too, and reminders
// count from it.
func TestQuietHoursHoldUntilTheyEnd(t *testing.T) {
	b := newPingBoard(t, schema)
	b.quiet(`"23:00-08:00"`)
	b.at(10, "22:00:00")
	b.at(10, "22:02:00")
	b.want(schemaPing)
	b.list(schema, login)
	b.at(10, "22:58:00")
	b.at(10, "23:00:00") // login is due, and the start is included
	b.at(11, "00:30:00") // schema's reminder is due
	b.at(11, "07:59:59")
	b.want()
	b.at(11, "08:00:00")
	b.want(bothPing)
	b.at(11, "09:59:59")
	b.want()
	b.at(11, "10:00:00")
	b.want("herr-nilsson-r: still waiting on you --body Approve the schema · tab [2] kid-a")
}

func TestQuietHoursWithinOneDay(t *testing.T) {
	b := newPingBoard(t, schema)
	b.quiet(`"12:00-13:00"`)
	b.at(10, "11:57:59")
	b.at(10, "11:59:59") // a second before the start
	b.want(schemaPing)
	b.list(schema, login)
	b.at(10, "12:00:00")
	b.at(10, "12:59:59")
	b.want()
	b.at(10, "13:00:00")
	b.want(bothPing)
}

// Before the start of a daytime window the last end was yesterday's: a ping of
// this morning is not due again.
func TestQuietHoursEndedYesterday(t *testing.T) {
	b := newPingBoard(t, schema)
	b.quiet(`"12:00-13:00"`)
	b.at(10, "08:58:00")
	b.at(10, "09:00:00")
	b.want(schemaPing)
	b.at(10, "09:05:00")
	b.at(10, "10:59:00")
	b.want()
}

func TestQuietHoursMorningPingLeavesOutTheAnswered(t *testing.T) {
	b := newPingBoard(t, schema, login)
	b.quiet(`"23:00-08:00"`)
	b.at(11, "01:00:00")
	b.list(login)
	b.at(11, "02:00:00")
	b.at(11, "08:00:00")
	b.want("herr-nilsson-r: waiting on you --body Run the login wizard · tab [2] kid-a")
	b.at(11, "23:30:00")
	b.list()
	b.at(12, "08:00:00")
	b.want()
}

// A shared notification names three, in the list's order, and counts the rest.
func TestPingSharedNamesThree(t *testing.T) {
	var waiting []nilsson.Waiting
	for _, a := range []string{"One", "Two", "Three", "Four", "Five"} {
		waiting = append(waiting, nilsson.Waiting{Action: a, Tab: "kid-a"})
	}
	b := newPingBoard(t, waiting...)
	b.after(0)
	b.after(2 * time.Minute)
	b.want("herr-nilsson-r: 5 things wait on you --body One · tab [2] kid-a; Two · tab [2] kid-a; Three · tab [2] kid-a; and 2 more")
	b.after(5 * time.Minute)
	b.want() // the two not named are pinged too
}

func TestQuietHoursAcrossRestarts(t *testing.T) {
	b := newPingBoard(t, schema)
	b.quiet(`"23:00-08:00"`)
	b.at(10, "22:00:00")
	b.at(10, "22:02:00")
	b.want(schemaPing)
	b.restart()
	b.at(11, "03:00:00")
	b.want()
	b.restart() // not running at the end
	b.at(11, "09:00:00")
	b.want(schemaPing)
	b.restart()
	b.at(11, "09:05:00")
	b.want()
}

func TestQuietHoursChangeWithoutRestart(t *testing.T) {
	b := newPingBoard(t, schema)
	b.quiet(`"23:00-08:00"`)
	b.at(10, "23:30:00")
	b.at(10, "23:40:00")
	b.want()
	b.quiet(`"01:00-02:00"`)
	b.at(10, "23:41:00")
	b.want(schemaPing)
	b.quiet(`"23:00-08:00"`)
	b.list(schema, login)
	b.at(10, "23:45:00")
	b.at(10, "23:50:00")
	b.want()
	b.settings(`{}`)
	b.at(10, "23:51:00")
	b.want("herr-nilsson-r: waiting on you --body Run the login wizard · tab [2] kid-a")
}

// A setting that cannot be read is told on the status line, and nothing is held.
func TestQuietHoursUnreadableSettingHoldsNothing(t *testing.T) {
	for _, settings := range []string{
		`{"pibbi":{"quietHours":"23-8"}}`,
		`{"pibbi":{"quietHours":"23:00-24:30"}}`,
		`{"pibbi":{"quietHours":"08:00-08:00"}}`,
		`{"pibbi":{"quietHours":""}}`,
		`{"pibbi":{"quietHours":2300}}`,
		`{"pibbi":`,
	} {
		b := newPingBoard(t, schema)
		b.settings(settings)
		b.at(11, "02:00:00")
		if !b.m.statusErr || !strings.Contains(b.m.status, "pibbi.quietHours") {
			t.Errorf("%s: status = %q, want an error naming the setting", settings, b.m.status)
		}
		b.at(11, "02:02:00")
		b.want(schemaPing)
		b.at(11, "02:02:01")
		if !strings.Contains(b.m.status, "pibbi.quietHours") {
			t.Errorf("%s: status = %q, want the error after the ping too", settings, b.m.status)
		}
		b.quiet(`"23:00-08:00"`)
		b.at(11, "02:02:02")
		if strings.Contains(b.m.status, "pibbi.quietHours") {
			t.Errorf("%s: status = %q after the setting was fixed", settings, b.m.status)
		}
	}
}

// The setting's error takes the status line from neither another error nor a
// running action.
func TestQuietHoursUnreadableSettingKeepsTheStatus(t *testing.T) {
	b := newPingBoard(t, schema)
	b.quiet(`"23-8"`)
	b.h.fail = "notification show"
	b.at(11, "02:00:00")
	b.at(11, "02:02:00") // the notification fails
	b.at(11, "02:02:01")
	if !b.m.statusErr || !strings.Contains(b.m.status, "herdr failed") {
		t.Errorf("status = %q, want the other error kept", b.m.status)
	}

	b = newPingBoard(t, schema)
	b.quiet(`"23-8"`)
	b.m.act(confirmAct{busy: "queueing #43"}) // not run: still running
	b.at(11, "02:00:00")
	if b.m.status != "queueing #43…" {
		t.Errorf("status = %q, want the running action's", b.m.status)
	}
}

var (
	// A red item that is no production incident, and two that are.
	release = nilsson.Waiting{Action: "Approve the release", Tab: "kid-a", Urgency: "red"}
	restore = nilsson.Waiting{Action: "Restore the database", Tab: "kid-a", Urgency: "grey", ProductionIncident: true}
	rotate  = nilsson.Waiting{Action: "Rotate the leaked key", Tab: "kid-a", ProductionIncident: true}
)

const (
	restorePing  = "herr-nilsson-r: waiting on you --body Restore the database · tab [2] kid-a"
	restoreAgain = "herr-nilsson-r: still waiting on you --body Restore the database · tab [2] kid-a"
)

// nightBoard is a board in quiet hours 23:00-08:00 at 23:30, with waiting.
func nightBoard(t *testing.T, waiting ...nilsson.Waiting) *pingBoard {
	b := newPingBoard(t, waiting...)
	b.quiet(`"23:00-08:00"`)
	b.at(10, "23:30:00")
	return b
}

// Spec #585: in quiet hours only a production incident pings, alone, and again
// every 15 minutes wherever it stands; the morning ping has it too.
func TestQuietHoursProductionIncidentPings(t *testing.T) {
	b := nightBoard(t, release, restore)
	b.at(10, "23:31:59")
	b.want()
	b.at(10, "23:32:00")
	b.want(restorePing)
	b.at(10, "23:46:59")
	b.want()
	b.at(10, "23:47:00")
	b.want(restoreAgain)
	b.at(11, "00:02:00")
	b.want(restoreAgain)
	b.at(11, "07:59:00")
	b.want(restoreAgain)
	b.at(11, "08:00:00")
	b.want("herr-nilsson-r: 2 things wait on you --body Approve the release · tab [2] kid-a; Restore the database · tab [2] kid-a")
}

func TestQuietHoursProductionIncidentsShareOne(t *testing.T) {
	b := nightBoard(t, schema, restore)
	b.at(10, "23:31:00")
	b.list(schema, restore, rotate)
	b.at(10, "23:31:30")
	b.at(10, "23:32:00")
	b.want("herr-nilsson-r: 2 things wait on you --body Restore the database · tab [2] kid-a; Rotate the leaked key · tab [2] kid-a")
	b.at(10, "23:47:00")
	b.want(restoreAgain)
}

// An item pinged in the evening and marked at night is pinged again; once the
// mark is off it is quiet, and a second mark pings it anew.
func TestQuietHoursItemMarkedAtNight(t *testing.T) {
	plain := restore
	plain.ProductionIncident = false
	b := newPingBoard(t, plain)
	b.quiet(`"23:00-08:00"`)
	b.at(10, "22:00:00")
	b.at(10, "22:02:00")
	b.want(restorePing)
	b.at(10, "23:30:00")
	b.want()
	b.list(restore)
	b.at(10, "23:40:00")
	b.at(10, "23:41:59")
	b.want()
	b.at(10, "23:42:00")
	b.want(restorePing)
	b.restart()
	b.at(10, "23:43:00")
	b.want()
	b.list(plain)
	b.at(11, "01:00:00")
	b.want()
	b.list(restore)
	b.at(11, "01:01:00")
	b.at(11, "01:03:00")
	b.want(restorePing)
}

func TestQuietHoursRemindLimitsProductionIncidents(t *testing.T) {
	for remind, again := range map[time.Duration]bool{5 * time.Minute: true, 0: false} {
		b := nightBoard(t, restore)
		b.m.Remind = remind
		b.at(10, "23:32:00")
		b.want(restorePing)
		b.at(10, "23:37:00")
		if again {
			b.want(restoreAgain)
		} else {
			b.at(11, "05:00:00")
			b.want()
		}
	}
}

func TestQuietHoursProductionIncidentNotReady(t *testing.T) {
	gone := restore
	gone.Tab = "" // names no tab: not ready
	b := nightBoard(t, gone)
	b.at(10, "23:45:00")
	b.want()
}

// One marked before its tab asks anything still waits, once it is ready, the 2
// minutes in which new ones share a ping.
func TestQuietHoursProductionIncidentReadyLater(t *testing.T) {
	b := newPingBoard(t, restore)
	b.quiet(`"23:00-08:00"`)
	b.m.ov.tabs[""][1].Prompt = nilsson.PromptNone
	b.at(10, "23:30:00")
	b.m.ov.tabs[""][1].Prompt = nilsson.PromptOpen
	b.at(10, "23:40:00")
	b.at(10, "23:41:59")
	b.want()
	b.at(10, "23:42:00")
	b.want(restorePing)
}

// Outside quiet hours, or with none set, the mark changes nothing: a grey item
// is reminded every 2 hours, one pinged is not pinged again for being marked.
func TestPingProductionIncidentOutsideQuietHours(t *testing.T) {
	for _, hours := range []string{`"23:00-08:00"`, ""} {
		plain := restore
		plain.ProductionIncident = false
		b := newPingBoard(t, plain)
		if hours != "" {
			b.quiet(hours)
		}
		b.at(10, "12:00:00")
		b.at(10, "12:02:00")
		b.want(restorePing)
		b.list(restore)
		b.at(10, "12:10:00")
		b.at(10, "14:01:59")
		b.want()
		b.at(10, "14:02:00")
		b.want(restoreAgain)
	}
}
