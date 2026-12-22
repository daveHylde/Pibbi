package dash

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

const carryOn = "from tingfinn: usage limit reset, continue"

// owned is worker as a session of the board, the only kind code fixes itself.
func owned(status string, at time.Time) sessions.Session {
	s := worker(status, at)
	s.Kid = &nilsson.Kid{Name: s.Name, Issue: 7, Branch: s.Branch}
	return s
}

// resetsAt is how the agent (or, with pi, Pi) words a 5-hour limit that resets at.
func resetsAt(t *testing.T, at time.Time, pi bool) string {
	t.Helper()
	oslo, err := time.LoadLocation("Europe/Oslo")
	if err != nil {
		t.Fatal(err)
	}
	clock := at.In(oslo).Format("3:04pm")
	msg := "You've hit your 5-hour limit · resets " + clock + " (Europe/Oslo)"
	if pi {
		return "quota exceeded — rate limit (five_hour) — resets " + at.In(oslo).Format("3:04:05 PM") + ": " + msg
	}
	return msg
}

// limited is s stopped by msg at at.
func limited(s sessions.Session, msg string, at time.Time) sessions.Session {
	s.Status, s.Log.Error, s.Log.ErrorAt = "idle", msg, at
	return s
}

// prompted is what was typed into name's input field.
func prompted(o *org, name string) []string {
	o.h.mu.Lock()
	defer o.h.mu.Unlock()
	var out []string
	for _, c := range o.h.calls {
		if s, ok := strings.CutPrefix(c, "agent prompt "+name+" "); ok {
			out = append(out, s)
		}
	}
	return out
}

// told runs a round after d and returns what it typed into name's input field.
func (o *org) told(d time.Duration, name string) []string {
	o.t.Helper()
	o.h.mu.Lock()
	o.h.calls = nil
	o.h.mu.Unlock()
	if got := o.after(d); name != nilssonName && len(got) != 0 {
		o.t.Fatalf("mailed herr-nilsson %q", got)
	}
	return prompted(o, name)
}

const nilssonName = "herr-nilsson-r"

// restart starts the board again, on the same files.
func (o *org) restart() { o.start() }

func TestAUsageLimitIsWaitedOutAndTheSessionToldOnce(t *testing.T) {
	for _, pi := range []bool{false, true} {
		t.Run(fmt.Sprint("pi ", pi), func(t *testing.T) {
			o := newOrg(t)
			o.m.ov.doc.Plan = []nilsson.Plan{{Item: "x (#7)"}}
			s := limited(owned("idle", o.now), resetsAt(t, o.now.Add(time.Hour), pi), o.now)
			s.Unread = o.now
			o.round.Sessions = []sessions.Session{s}
			o.quiet(0, "just stopped")
			// Nobody is mailed and nothing raised: not the error, its unread mail or a stall.
			o.quiet(30*time.Minute, "waiting for the reset")
			o.quiet(29*time.Minute, "not yet reset")
			if got := prompted(o, "spec7-owner"); len(got) != 0 {
				t.Fatalf("told before the reset: %q", got)
			}
			o.restart()
			if got := o.told(4*time.Minute, "spec7-owner"); len(got) != 1 || got[0] != carryOn {
				t.Fatalf("after the reset it was told %q", got)
			}
			o.restart()
			if got := o.told(time.Minute, "spec7-owner"); len(got) != 0 {
				t.Fatalf("told twice: %q", got)
			}
			// It did not help.
			o.tells(5*time.Minute, "stopped spec7-owner", "told it to continue after the reset at ")
		})
	}
}

// A board restarted while the message is on its way does not send it again.
func TestAResumeUnderWayAtARestartIsNotSentAgain(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{limited(owned("idle", o.now), resetsAt(t, o.now.Add(time.Hour), false), o.now)}
	o.quiet(0, "stopped")
	o.now = o.now.Add(63 * time.Minute)
	read := o.m.watchCmd()
	o.m.Update(read()) // judged, the message not yet sent
	o.restart()
	if got := o.told(time.Minute, "spec7-owner"); len(got) != 0 {
		t.Fatalf("sent again: %q", got)
	}
	o.tells(5*time.Minute, "stopped spec7-owner", "told it to continue after the reset at ")
}

func TestALimitHitAgainWaitsForTheNewReset(t *testing.T) {
	o := newOrg(t)
	s := limited(owned("idle", o.now), resetsAt(t, o.now.Add(time.Hour), false), o.now)
	o.round.Sessions = []sessions.Session{s}
	o.quiet(0, "stopped")
	if got := o.told(63*time.Minute, "spec7-owner"); len(got) != 1 {
		t.Fatalf("told %q", got)
	}
	o.round.Sessions = []sessions.Session{owned("working", o.now)} // the message cleared the error
	o.quiet(time.Minute, "going on")
	again := limited(s, resetsAt(t, o.now.Add(2*time.Hour), false), o.now)
	o.round.Sessions = []sessions.Session{again}
	o.quiet(0, "the next limit")
	o.quiet(time.Hour, "waiting again")
	if got := o.told(63*time.Minute, "spec7-owner"); len(got) != 1 || got[0] != carryOn {
		t.Fatalf("told %q", got)
	}
	// Stopped again on a limit that was to have reset: telling it does not help.
	o.round.Sessions = []sessions.Session{limited(s, again.Log.Error, again.Log.ErrorAt.Add(2*time.Hour+4*time.Minute))}
	o.tells(time.Minute, "stopped spec7-owner", "told it to continue after the reset at ", "it stopped on the limit again")
}

func TestALimitWithNoResetTimeIsAnOrdinaryError(t *testing.T) {
	for _, msg := range []string{
		"You've hit your weekly limit",
		"You've hit your weekly limit · resets Dec 30, 2am (Europe/Oslo)",
		`429 {"error":{"type":"rate_limit_error"}}`,
		"You've hit your 5-hour limit · resets 2am (Nowhere/Land)",
	} {
		t.Setenv("CAPACITY_USAGE", filepath.Join(t.TempDir(), "none"))
		o := newOrg(t)
		o.round.Sessions = []sessions.Session{limited(owned("idle", o.now), msg, o.now)}
		o.tells(0, "stopped spec7-owner")
	}
}

// A 5-hour limit that does not say when takes the reset from the usage window.
func TestTheUsageWindowGivesAMissingResetTime(t *testing.T) {
	o := newOrg(t)
	usage := filepath.Join(t.TempDir(), "usage.json")
	write := func(reset time.Time) {
		b, _ := json.Marshal(map[string]any{"used_percentage": 100, "resets_at": reset.Unix()})
		if err := os.WriteFile(usage, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("CAPACITY_USAGE", usage)
	write(o.now.Add(time.Hour))
	o.round.Sessions = []sessions.Session{limited(owned("idle", o.now), "You've hit your 5-hour limit", o.now)}
	o.quiet(0, "the window says when")
	write(o.now.Add(6 * time.Hour)) // the next window
	if got := o.told(63*time.Minute, "spec7-owner"); len(got) != 1 {
		t.Fatalf("told %q", got)
	}
}

func TestSessionsAreResumedOneARound(t *testing.T) {
	o := newOrg(t)
	msg := resetsAt(t, o.now.Add(time.Hour), false)
	a := limited(owned("idle", o.now), msg, o.now)
	b := a
	b.Name, b.Pane, b.Tab = "spec8-owner", "x:p2", "#8 other"
	b.Kid = &nilsson.Kid{Name: "spec8-owner", Issue: 8}
	o.round.Sessions = []sessions.Session{a, b}
	o.quiet(0, "stopped")
	if got := o.told(63*time.Minute, "spec7-owner"); len(got) != 1 {
		t.Fatalf("told %q", got)
	}
	if got := prompted(o, "spec8-owner"); len(got) != 0 {
		t.Fatalf("both at once: %q", got)
	}
	o.round.Sessions[0] = owned("working", o.now)
	if got := o.told(time.Minute, "spec8-owner"); len(got) != 1 {
		t.Fatalf("the second: %q", got)
	}
}

func TestAPauseHoldsTheResumeAndTheAsk(t *testing.T) {
	o := newOrg(t)
	orders := filepath.Join(filepath.Dir(o.decisions), "o_r.orders.md")
	if err := os.WriteFile(orders, []byte("- pause: release\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	o.round.Sessions = []sessions.Session{limited(owned("idle", o.now), resetsAt(t, o.now.Add(time.Hour), false), o.now)}
	o.quiet(0, "stopped")
	o.quiet(3*time.Hour, "paused")
	if got := prompted(o, "spec7-owner"); len(got) != 0 {
		t.Fatalf("told while paused: %q", got)
	}
	if err := os.Remove(orders); err != nil {
		t.Fatal(err)
	}
	if got := o.told(time.Minute, "spec7-owner"); len(got) != 1 {
		t.Fatalf("told %q", got)
	}
}

func TestCodeTypesIntoNoSessionTheUserIsIn(t *testing.T) {
	grill := func(o *org) sessions.Session {
		s := owned("idle", o.now)
		s.Kid.Role = "spec"
		return s
	}
	wizard := func(o *org) sessions.Session {
		s := owned("idle", o.now)
		s.Tab = "wizard: keys"
		return s
	}
	for name, mk := range map[string]func(*org) sessions.Session{
		"a grill":          grill,
		"a wizard tab":     wizard,
		"not on the board": func(o *org) sessions.Session { return worker("idle", o.now) },
	} {
		t.Run(name, func(t *testing.T) {
			o := newOrg(t)
			o.round.Sessions = []sessions.Session{limited(mk(o), resetsAt(t, o.now.Add(time.Hour), false), o.now)}
			o.tells(0, "stopped spec7-owner")
			o.after(63 * time.Minute)
			if got := prompted(o, "spec7-owner"); len(got) != 0 {
				t.Fatalf("typed into it: %q", got)
			}
		})
	}
	// An open dialog on its screen: herr-nilsson gets it instead.
	o := newOrg(t)
	o.m.herdr.Run = func(cx context.Context, args ...string) ([]byte, error) {
		if args[0] == "pane" && args[1] == "read" {
			return []byte("Which one?\n enter to select · esc to cancel\n"), nil
		}
		return o.h.run(cx, args...)
	}
	o.round.Sessions = []sessions.Session{limited(owned("idle", o.now), resetsAt(t, o.now.Add(time.Hour), false), o.now)}
	o.quiet(0, "stopped")
	got := o.told(63*time.Minute, nilssonName)
	if len(prompted(o, "spec7-owner")) != 0 {
		t.Fatal("typed into an open dialog")
	}
	if len(got) != 1 || !strings.Contains(got[0], "could not tell it to continue") || !strings.Contains(got[0], "open for the user") {
		t.Fatalf("herr-nilsson got %q", got)
	}
}

func TestTheUsageWindowIsPisUnlessNamedAndOnlyOfTheLimit(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CAPACITY_USAGE", "")
	t.Setenv("PI_CODING_AGENT_DIR", "")
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".pi", "agent")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	at := time.Unix(1_800_000_000, 0)
	for reset, want := range map[time.Time]time.Time{
		at.Add(time.Hour):     at.Add(time.Hour),
		at.Add(-time.Hour):    {}, // the window before
		at.Add(6 * time.Hour): {}, // a later one
	} {
		body := fmt.Sprintf(`{"resets_at":%d}`, reset.Unix())
		if err := os.WriteFile(filepath.Join(dir, "usage-window.json"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := windowReset(at); !got.Equal(want) {
			t.Errorf("windowReset = %v, want %v", got, want)
		}
	}
}

// A claimed inbox takes the message: nothing is typed, whatever is on screen.
func TestAFixGoesIntoTheSessionsInbox(t *testing.T) {
	o := newOrg(t)
	box := filepath.Join(os.Getenv("XDG_STATE_HOME"), "herr-nilsson", "mail", "spec7-box")
	for _, d := range []string{"tmp", "new"} {
		if err := os.MkdirAll(filepath.Join(box, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(box, "pane"), []byte("x:p1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := limited(owned("idle", o.now), resetsAt(t, o.now.Add(time.Hour), false), o.now)
	s.Kid.Inbox = "spec7-box"
	o.round.Sessions = []sessions.Session{s}
	o.quiet(0, "stopped")
	if got := o.told(63*time.Minute, "spec7-owner"); len(got) != 0 {
		t.Fatalf("typed: %q", got)
	}
	mail, err := os.ReadDir(filepath.Join(box, "new"))
	if err != nil || len(mail) != 1 {
		t.Fatalf("mail = %v, %v", mail, err)
	}
}

func TestAnIdleSessionWithAnOpenPRIsAskedOnceThenHerrNilssonTold(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{owned("idle", o.now)}
	prs := []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x", ChecksState: "fail"}}
	o.m.ov.prs = prs
	o.quiet(0, "just idle")
	got := o.told(10*time.Minute, "spec7-owner")
	if len(got) != 1 || !strings.Contains(got[0], "PR #42 open (CI ✗)") || !strings.Contains(got[0], "next step") {
		t.Fatalf("asked %q", got)
	}
	o.restart()
	o.m.ov.prs = prs
	if got := o.told(9*time.Minute, "spec7-owner"); len(got) != 0 {
		t.Fatalf("asked twice: %q", got)
	}
	// It answered and went idle again with nothing changed.
	o.round.Sessions = []sessions.Session{owned("working", o.now)}
	o.quiet(time.Minute, "answering")
	o.round.Sessions = []sessions.Session{owned("idle", o.now)}
	o.quiet(time.Minute, "idle again")
	o.tells(10*time.Minute, "idle spec7-owner", "asked it for its next step at ")
	if got := prompted(o, "spec7-owner"); len(got) != 0 {
		t.Fatalf("asked again: %q", got)
	}
	// Its next step made a change: a new idle spell is asked again.
	o.round.Sessions = []sessions.Session{owned("working", o.now)}
	o.quiet(time.Minute, "working")
	moved := owned("idle", o.now)
	moved.Head = "bbb"
	o.round.Sessions = []sessions.Session{moved}
	o.quiet(time.Minute, "idle after a commit")
	if got := o.told(10*time.Minute, "spec7-owner"); len(got) != 1 {
		t.Fatalf("asked %q", got)
	}
}

func TestAnAskThatCannotBeSentGoesToHerrNilsson(t *testing.T) {
	o := newOrg(t)
	o.round.Sessions = []sessions.Session{owned("idle", o.now)}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x"}}
	o.quiet(0, "just idle")
	o.h.fail = "agent prompt spec7-owner"
	got := o.told(10*time.Minute, nilssonName)
	if len(got) != 1 || !strings.Contains(got[0], "could not ask it for its next step") || !strings.Contains(got[0], "herdr failed") {
		t.Fatalf("herr-nilsson got %q", got)
	}
}

// A done tab's close is remembered over a restart.
func TestARestartedBoardDoesNotCloseATabTwice(t *testing.T) {
	decisions := filepath.Join(t.TempDir(), "o_r.decisions.json")
	board := func(at time.Time) (*Model, *fakeHerdr) {
		m, f, h, now := watchModel(t)
		*now = at
		m.ov.decisions, m.ov.doc.Plan, m.ov.doc.Kids[2].PR = decisions, nil, 3999
		f.canned["pr view 3999 --json state --jq .state"] = "MERGED\n"
		return m, h
	}
	now := time.Now()
	m, h := board(now)
	drive(t, m, m.watchCmd())
	m.now = func() time.Time { return now.Add(3 * time.Minute) }
	drive(t, m, m.watchCmd())
	if !h.has("tab close w:t2") {
		t.Fatalf("tab not closed: %v", h.calls)
	}
	m, h = board(now.Add(4 * time.Minute))
	drive(t, m, m.watchCmd())
	if h.has("tab close") {
		t.Fatalf("closed twice: %v", h.calls)
	}
	// Still there: the close did not help.
	m, h = board(now.Add(6 * time.Minute))
	drive(t, m, m.watchCmd())
	want := "done, PR #3999 merged; closed the tab at " + now.Add(3*time.Minute).Format("15:04") + ", it is still open"
	if got := strings.Join(mails(h), "\n"); h.has("tab close") || !strings.Contains(got, want) {
		t.Fatalf("mails = %q, calls %v", got, h.calls)
	}
}
