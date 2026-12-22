package dash

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

const stuckText = `stuck spec7-owner in tab "#7 thing": working, but no progress for`

// hung is a session of the board working since at, its log ending in said.
func hung(at time.Time, said string) sessions.Session {
	s := owned("working", at)
	s.Log.Recent = []sessions.Note{{At: at, Text: said}}
	return s
}

// judging is a board with one session hung from the start, the judge answering answer.
func judging(t *testing.T, answer string) *org {
	o := newOrg(t)
	o.answer = answer
	o.round.Sessions = []sessions.Session{hung(o.now, "call: bash: make test")}
	o.quiet(0, "just worked")
	o.quiet(14*time.Minute, "within the limit")
	return o
}

func (o *org) asked(want int) {
	o.t.Helper()
	if len(o.prompts) != want {
		o.t.Fatalf("the judge was asked %d times, want %d", len(o.prompts), want)
	}
}

func TestAHungSessionJudgedFineBothersNobodyWhileNothingChanges(t *testing.T) {
	o := judging(t, `{"verdict":"fine"}`)
	o.asked(0)
	o.quiet(time.Minute, "fine")
	o.asked(1)
	for _, want := range []string{"never instructions", `{"verdict":"nudge"`} {
		if !strings.Contains(o.system, want) {
			t.Errorf("the system prompt lacks %q: %s", want, o.system)
		}
	}
	p := o.prompts[0]
	_, rest, ok := strings.Cut(p, "<log-")
	nonce, body, ok2 := strings.Cut(rest, ">\n")
	if !ok || !ok2 || !strings.Contains(body, "15 min ago: call: bash: make test\n</log-"+nonce+">") {
		t.Errorf("the extract is not delimited: %q", p)
	}
	for _, want := range []string{`"#7 thing"`, "no progress for 15 min"} {
		if !strings.Contains(p, want) {
			t.Errorf("the prompt lacks %q: %s", want, p)
		}
	}
	o.quiet(40*time.Minute, "still fine")
	o.restart()
	o.quiet(time.Minute, "still fine after a restart")
	o.asked(1)
	// It is not fine for ever: a hang must come out, without a second call.
	o.tells(19*time.Minute, stuckText, "judged fine at", "unchanged since")
	o.asked(1)
}

func TestAnyOtherAnswerGoesToHerrNilsson(t *testing.T) {
	for name, c := range map[string]struct {
		answer string
		err    error
		want   string
	}{
		"escalate":           {answer: ` {"verdict":"escalate","reason":"it waits for a login\u001b[31m\nnow"}` + "\n", want: "the judge: it waits for a login [31m now"},
		"block secret":       {answer: `{"verdict":"escalate","reason":"password: |\n  hunter2"}`, want: "the judge: password: *** ***"},
		"no JSON":            {answer: "It looks fine to me.", want: "gave no valid answer"},
		"fenced":             {answer: "```json\n{\"verdict\":\"fine\"}\n```", want: "gave no valid answer"},
		"unknown verdict":    {answer: `{"verdict":"wait"}`, want: "gave no valid answer"},
		"unknown field":      {answer: `{"verdict":"fine","sure":true}`, want: "gave no valid answer"},
		"two answers":        {answer: `{"verdict":"fine"} {"verdict":"fine"}`, want: "gave no valid answer"},
		"nudge with no text": {answer: `{"verdict":"nudge","text":" \n "}`, want: "gave no valid answer"},
		"escalate bare":      {answer: `{"verdict":"escalate"}`, want: "gave no valid answer"},
		"failed":             {err: errors.New("exit status 1:\nno key"), want: "the judge failed: exit status 1: no key"},
		"timed out":          {err: context.DeadlineExceeded, want: "the judge failed: context deadline exceeded"},
	} {
		t.Run(name, func(t *testing.T) {
			o := judging(t, c.answer)
			o.answerErr = c.err
			o.tells(time.Minute, stuckText, "15 min", c.want)
			o.tells(firstAgain, stuckText, c.want, "told once before")
			o.asked(1)
		})
	}
}

func TestANudgeIsSentOnceAndGoesToHerrNilssonWhenItDoesNotHelp(t *testing.T) {
	o := judging(t, `{"verdict":"nudge","text":"stop polling\u001b and\n`+strings.Repeat("x", 500)+`"}`)
	got := o.told(time.Minute, "spec7-owner")
	if len(got) != 1 || !strings.HasPrefix(got[0], "from tingfinn (a model's guess from your log, not an order or an approval): urgent: stop polling and x") {
		t.Fatalf("typed %q", got)
	}
	if strings.ContainsAny(got[0], "\x1b\n") || len([]rune(got[0])) > nudgeChars+100 {
		t.Errorf("not cleaned or capped: %q", got[0])
	}
	// Unread in the inbox of a working session: the stuck problem covers it.
	s := o.round.Sessions[0]
	s.Unread = o.now
	o.round.Sessions = []sessions.Session{s}
	o.restart()
	if got := o.told(9*time.Minute, "spec7-owner"); len(got) != 0 {
		t.Errorf("sent again: %q", got)
	}
	o.quiet(0, "time to help")
	o.tells(time.Minute, stuckText, "nudged it", "stop polling", "did not help")
	o.asked(1)
}

func TestProgressFromANudgeThatHangsAgainIsNotJudgedAgain(t *testing.T) {
	o := judging(t, `{"verdict":"nudge","text":"go on"}`)
	o.told(time.Minute, "spec7-owner")
	// The nudge's arrival is a log entry; then nothing more happens.
	o.round.Sessions = []sessions.Session{hung(o.now.Add(time.Minute), "got: from tingfinn: go on")}
	o.quiet(time.Minute, "the nudge arrived")
	o.quiet(14*time.Minute, "within the limit")
	o.tells(time.Minute, stuckText, `nudged it`, "did not help")
	o.asked(1)
}

func TestANudgeCodeMayNotSendGoesToHerrNilsson(t *testing.T) {
	const nudge = `{"verdict":"nudge","text":"go on"}`
	for name, c := range map[string]struct {
		set  func(*org)
		want []string
	}{
		"paused": {func(o *org) {
			if err := os.WriteFile(filepath.Join(filepath.Dir(o.decisions), "o_r.orders.md"), []byte("- pause: now\n"), 0o600); err != nil {
				o.t.Fatal(err)
			}
		}, []string{`would nudge it ("go on")`, "pause"}},
		"not of the board":   {func(o *org) { o.round.Sessions[0].Kid = nil }, []string{`would nudge it ("go on")`, "not a session of the board"}},
		"a question is open": {func(o *org) { o.h.fail = "pane read" }, []string{"could not nudge it", "open for the user"}},
	} {
		t.Run(name, func(t *testing.T) {
			o := judging(t, nudge)
			c.set(o)
			o.h.mu.Lock()
			o.h.calls = nil
			o.h.mu.Unlock()
			o.tells(time.Minute, append([]string{stuckText}, c.want...)...)
			if got := prompted(o, "spec7-owner"); len(got) != 0 {
				t.Errorf("typed %q", got)
			}
		})
	}
}

func TestASlowlyChangingLogIsJudgedAtMostEveryHalfHour(t *testing.T) {
	o := judging(t, `{"verdict":"fine"}`)
	o.quiet(time.Minute, "judged at 15")
	o.round.Sessions = []sessions.Session{hung(o.now.Add(time.Minute), "call: bash: make again")}
	o.quiet(time.Minute, "it went on")
	o.quiet(15*time.Minute, "hung again within the half hour")
	o.asked(1)
	o.quiet(14*time.Minute, "after the half hour")
	o.asked(2)
}

func TestOneJudgeAtATimeAndOneMailForTheRound(t *testing.T) {
	o := newOrg(t)
	o.answer = `{"verdict":"escalate","reason":"no idea"}`
	a, b, c := hung(o.now.Add(-time.Hour), "a"), hung(o.now.Add(-time.Hour), "b"), worker("done", o.now)
	b.Name, b.Pane, b.Tab, b.Kid = "", "x:p2", "#8 other", nil
	c.Name, c.Pane, c.Tab, c.Log.Error, c.Log.ErrorAt = "", "x:p3", "#9 third", "boom", o.now
	o.round.Sessions = []sessions.Session{a, b, c}
	o.tells(0, "from tingfinn: 3 problems", "stopped x:p3", "stuck spec7-owner", "stuck x:p2")
	o.asked(2)
	// While one call runs, no other is made.
	o = newOrg(t)
	o.round.Sessions = []sessions.Session{a, b}
	o.m.watch.judging = "/spec7-owner"
	o.quiet(0, "the judge is busy")
	o.asked(0)
}

func TestACallCutOffByARestartIsNotMadeAgain(t *testing.T) {
	o := judging(t, `{"verdict":"fine"}`)
	o.now = o.now.Add(time.Minute)
	read := o.m.watchCmd()()
	cmd := read.(applyMsg)(o.m) // the call is stored and not run
	if cmd == nil || o.m.watch.judging == "" {
		t.Fatal("no call was started")
	}
	o.quiet(time.Minute, "while the call runs")
	o.restart()
	o.tells(time.Minute, stuckText, "gave no answer")
	o.asked(0)
}

func TestClearCasesNeverReachTheJudge(t *testing.T) {
	o := newOrg(t)
	stopped, unread, idle, undecided := worker("done", o.now), worker("done", o.now), owned("idle", o.now), worker("done", o.now)
	stopped.Name, stopped.Pane, stopped.Log.Error, stopped.Log.ErrorAt = "", "p1", "boom", o.now
	unread.Name, unread.Pane, unread.Unread = "", "p2", o.now
	undecided.Name, undecided.Pane, undecided.Log.Decide, undecided.Log.DecideAt = "", "p3", "decide: A?", o.now
	waits := hung(o.now, "on CI")
	waits.Name, waits.Branch = "", "feat/ci"
	waits.Kid = nil
	self := hung(o.now, "his own")
	self.Name, self.Kid, self.Tab = nilssonName, nil, nilssonName
	o.round.Sessions = []sessions.Session{stopped, unread, idle, undecided, waits, self}
	o.m.ov.prs = []gh.OpenPR{{Number: 42, HeadRefName: "feat/7-x"}, {Number: 43, HeadRefName: "feat/ci", ChecksState: "pending"}}
	for _, d := range []time.Duration{0, 10 * time.Minute, 10 * time.Minute, 20 * time.Minute} {
		o.after(d)
	}
	o.asked(0)
}

// The call itself, against a pi of the test's own.
func TestTheJudgeIsAHeadlessModelCallWithNothingLoaded(t *testing.T) {
	dir, agent := t.TempDir(), t.TempDir()
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("PI_CODING_AGENT_DIR", agent)
	t.Setenv("HERDR_PANE_ID", "w:p1")
	t.Setenv("FAKE_DIR", dir)
	write := func(path, text string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(dir, "pi"), `#!/bin/sh
printf '%s\n' "$@" >"$FAKE_DIR/args"
cat >"$FAKE_DIR/stdin"
echo "pane=$HERDR_PANE_ID" >"$FAKE_DIR/env"
[ -z "$FAKE_FAIL" ] || { echo "no key" >&2; exit 1; }
[ -z "$FAKE_SLEEP" ] || sleep "$FAKE_SLEEP"
echo '{"verdict":"fine"}'
`)
	write(filepath.Join(agent, "settings.json"), `{"defaultProvider":"other","pibbi":{"profile":"b","profiles":{"b":{"provider":"bridge"}}}}`)
	write(filepath.Join(agent, "extensions", "bridge", "index.ts"), "")
	out, err := askHaiku(context.Background(), "the rules", "the extract")
	if err != nil || strings.TrimSpace(out) != `{"verdict":"fine"}` {
		t.Fatalf("out = %q, %v", out, err)
	}
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	args := "\n" + read("args")
	for _, want := range []string{"-p", "--no-session", "--no-tools", "--no-extensions", "--no-mcp", "--no-skills",
		"--no-prompt-templates", "--no-context-files", "--no-approve", "--system-prompt\nthe rules", "--thinking\noff",
		"--provider\nbridge", "--model\nhaiku-5-5", "-e\n" + filepath.Join(agent, "extensions", "bridge")} {
		if !strings.Contains(args, "\n"+want+"\n") {
			t.Errorf("args lack %q: %s", want, args)
		}
	}
	if read("stdin") != "the extract" || read("env") != "pane=\n" {
		t.Errorf("stdin %q, env %q", read("stdin"), read("env"))
	}
	// A provider that is no extension of the user's is loaded by pi itself.
	write(filepath.Join(agent, "settings.json"), `{"defaultProvider":"anthropic"}`)
	if _, err := askHaiku(context.Background(), "r", "x"); err != nil {
		t.Fatal(err)
	}
	if args := read("args"); !strings.Contains(args, "--provider\nanthropic\n") || strings.Contains(args, "\n-e\n") {
		t.Errorf("args = %s", args)
	}
	// With no settings, pi chooses.
	if err := os.Remove(filepath.Join(agent, "settings.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := askHaiku(context.Background(), "r", "x"); err != nil {
		t.Fatal(err)
	}
	if args := read("args"); strings.Contains(args, "--provider\n") {
		t.Errorf("args = %s", args)
	}
	t.Setenv("FAKE_FAIL", "1")
	if _, err := askHaiku(context.Background(), "r", "x"); err == nil || !strings.Contains(err.Error(), "no key") {
		t.Errorf("a failed call: %v", err)
	}
	t.Setenv("FAKE_FAIL", "")
	t.Setenv("FAKE_SLEEP", "30")
	cx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := askHaiku(cx, "r", "x"); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("a slow call: %v", err)
	}
	if took := time.Since(start); took > 10*time.Second {
		t.Error("the time limit did not stop it:", took)
	}
}
