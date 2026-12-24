package dash

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

// besideHerdr is a session at work in tab kid-a, with a plain terminal pane
// beside its agent showing screen, on this machine and on "box" when remote.
// Tab notes, in another workspace, has a plain pane too.
type besideHerdr struct {
	fakeHerdr
	screen, box string
	remote      bool
}

func (f *besideHerdr) run(cx context.Context, args ...string) ([]byte, error) {
	screen := f.screen
	if len(args) > 2 && args[0] == "--machine" {
		args, screen = args[2:], f.box
	}
	out, err := f.fakeHerdr.run(cx, args...)
	if err != nil {
		return nil, err
	}
	switch strings.Join(args, " ") {
	case "machine list --json":
		if f.remote {
			return []byte(`[{"label":"box","enabled":true}]`), nil
		}
	case "agent list":
		return []byte(`{"result":{"agents":[{"name":"herr-nilsson-r","tab_id":"w:t1","pane_id":"p1","workspace_id":"w"},` +
			`{"name":"kid-a","tab_id":"w:t2","pane_id":"p2","workspace_id":"w"}]}}`), nil
	case "tab list --workspace w":
		return []byte(`{"result":{"tabs":[{"tab_id":"w:t1","label":"[1] herr-nilsson-r","agent_status":"idle"},` +
			`{"tab_id":"w:t2","label":"[2] kid-a","agent_status":"working"}]}}`), nil
	case "pane list":
		return []byte(`{"result":{"panes":[{"pane_id":"p1","tab_id":"w:t1","agent":"pi","agent_status":"idle"},` +
			`{"pane_id":"p2","tab_id":"w:t2","agent":"pi","agent_status":"working"},{"pane_id":"p3","tab_id":"w:t2"},` +
			`{"pane_id":"p9","tab_id":"v:t1"}]}}`), nil
	case "pane read p2 --source visible":
		return []byte("thinking…"), nil
	case "pane read p3 --source recent-unwrapped --lines 40":
		return []byte(screen), nil
	case "pane process-info --pane p3":
		return []byte(`{"result":{"process_info":{"shell_pid":7,"foreground_processes":[{"pid":7,"argv":["bash"]}]}}}`), nil
	}
	return out, err
}

const besideRow = "a password, PIN or Enter prompt is open in a pane beside the session"

type besideTest struct {
	t   *testing.T
	m   *Model
	h   *besideHerdr
	dir string
	now time.Time
}

func newBeside(t *testing.T, h *besideHerdr, decisions string) *besideTest {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("XDG_STATE_HOME", dir)
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	if decisions == "" {
		decisions = `{"version":1,"repo":"o/r"}`
	}
	dp, sp := boardFiles(t, dir, decisions, "")
	b := &besideTest{t: t, h: h, dir: dir, now: time.Now()}
	b.m = New(gh.New(&fakeRunner{empty: true}, "o/r"), "o/r", dp, sp)
	b.m.herdr, b.m.Watch = nilsson.Herdr{Run: h.run}, true
	b.m.now = func() time.Time { return b.now }
	b.m.readSessions = func(context.Context, string, []nilsson.Kid, map[string]sessions.Log) sessions.Round {
		return sessions.Round{}
	}
	b.m.askJudge = func(context.Context, string, string) (string, error) { // never a real pi
		return `{"verdict":"escalate","reason":"cannot tell"}`, nil
	}
	drive(t, b.m, b.m.Init())
	return b
}

// later reads herdr again and runs the watch, after d.
func (b *besideTest) later(d time.Duration) {
	b.t.Helper()
	b.now = b.now.Add(d)
	drive(b.t, b.m, b.m.ovLoad(true, true))
	drive(b.t, b.m, b.m.watchCmd())
}

// told is the mails about a tab that waits on the user.
func (b *besideTest) told() (out []string) {
	for _, s := range mails(&b.h.fakeHerdr) {
		if strings.Contains(s, "waits on the user") {
			out = append(out, s)
		}
	}
	return out
}

func TestPromptBesideAWorkingSession(t *testing.T) {
	const row = "– " + besideRow + " · unranked: live from herdr, not on the decisions file yet · tab [2] kid-a"
	const mail = `from tingfinn: tab "kid-a" waits on the user (agent kid-a), not in Waiting on you: ` + besideRow
	for name, screen := range map[string]string{
		"password":    "$ ./deploy.sh\nPassword: ",
		"PIN":         " │ PIN: ______ │\n │ <OK> <Cancel> │\n └───┘\n",
		"press enter": "Press Enter to continue...",
	} {
		for _, machine := range []string{"", "box"} {
			t.Run(name+" "+machine, func(t *testing.T) {
				h := &besideHerdr{screen: screen, box: "❯ "}
				if machine != "" {
					h = &besideHerdr{screen: "❯ ", box: screen, remote: true}
				}
				b := newBeside(t, h, "")
				wantRow, wantMail := row, mail
				if machine != "" {
					wantRow = strings.Replace(row, "tab [2]", "tab box [2]", 1)
					wantMail = strings.Replace(mail, `"kid-a"`, `"kid-a" on box`, 1)
				}
				b.later(0)
				b.later(3 * time.Minute)
				if s := b.m.Snapshot(); !strings.Contains(s, wantRow) {
					t.Fatalf("snapshot:\n%s", s)
				}
				if got := b.told(); len(got) != 1 || got[0] != wantMail {
					t.Fatalf("mails = %q, want %q", got, wantMail)
				}
				h.screen, h.box = "❯ ", "❯ "
				b.later(time.Hour)
				b.later(time.Hour)
				if s := b.m.Snapshot(); strings.Contains(s, besideRow) {
					t.Errorf("answered, yet listed:\n%s", s)
				}
				if got := b.told(); len(got) != 1 {
					t.Errorf("answered, yet mailed again: %q", got)
				}
				if h.has("pane read p9") {
					t.Error("read a pane of another workspace")
				}
			})
		}
	}
}

// A parked session's prompt is open all the same.
func TestPromptBesideAParkedSession(t *testing.T) {
	b := newBeside(t, &besideHerdr{screen: "Password: "}, `{"version":1,"repo":"o/r","parked":[{"name":"kid-a","reason":"later"}]}`)
	b.later(0)
	b.later(3 * time.Minute)
	if s := b.m.Snapshot(); !strings.Contains(s, besideRow) || len(b.told()) != 1 {
		t.Errorf("mails = %q, snapshot:\n%s", b.told(), s)
	}
}

func TestNoRowForOrdinaryPanesBeside(t *testing.T) {
	for name, c := range map[string]struct{ screen, decisions string }{
		"a build":        {screen: "[3/9] compiling password_test.go"},
		"a dev server":   {screen: "  ➜  Local: http://localhost:5173/\n  ➜  press h + enter to show help"},
		"a log tail":     {screen: "12:00:01 bad password\n12:00:02 PIN accepted"},
		"an editor":      {screen: "password := read()\n~\n\"main.go\" 12L"},
		"a pager":        {screen: "Enter your password: to log in.\n:"},
		"a shell prompt": {screen: "Password: \nwrong PIN\n❯ "},
		"the user's own": {screen: "Password: ", decisions: `{"version":1,"repo":"o/r","yours":["kid-a"]}`},
	} {
		t.Run(name, func(t *testing.T) {
			b := newBeside(t, &besideHerdr{screen: c.screen}, c.decisions)
			b.later(0)
			b.later(3 * time.Minute)
			if s := b.m.Snapshot(); strings.Contains(s, besideRow) || len(b.told()) != 0 {
				t.Errorf("mails = %q, snapshot:\n%s", b.told(), s)
			}
		})
	}
}

func TestWaitingAddAcceptsAPromptBeside(t *testing.T) {
	for name, screen := range map[string]string{"password": "Password: ", "PIN": "Enter PIN: ", "press enter": "Press Enter to continue"} {
		for _, machine := range []string{"", "box"} {
			h := &besideHerdr{screen: screen}
			add := []string{"waiting", "add", "--tab", "kid-a", "--action", "Sign"}
			if machine != "" {
				h = &besideHerdr{screen: "❯ ", box: screen, remote: true}
				add = append(add, "--machine", machine)
			}
			b := newBoard(t, cmdHerdr{})
			b.c.Herdr = nilsson.Herdr{Run: h.run}
			if err := b.run(add...); err != nil {
				t.Errorf("%s %s: %v", name, machine, err)
			}
			h.screen, h.box = "❯ ", "❯ "
			b.refused("no question or prompt is open in its tab", add...)
		}
	}
}

// What the user types at a prompt, echoed on the screen, stays there.
func TestTypedValueNeverLeavesThePane(t *testing.T) {
	const typed = "hunter2-s3cret"
	h := &besideHerdr{screen: "PIN: " + typed + "\nPassword: ****"}
	b := newBeside(t, h, "")
	b.later(0)
	b.later(3 * time.Minute)
	if len(b.told()) != 1 {
		t.Fatalf("mails = %q", b.told())
	}
	c := Commands{Herdr: b.m.herdr, Now: func() time.Time { return b.now }, Repo: func(context.Context) (string, error) { return "o/r", nil }}
	if _, err := c.Run(context.Background(), []string{"waiting", "add", "--tab", "kid-a", "--action", "Sign", "--decisions", b.m.ov.decisions}); err != nil {
		t.Fatal(err)
	}
	h.screen = "Password: " + typed
	_, err := c.Run(context.Background(), []string{"waiting", "add", "--tab", "kid-a", "--action", "Again", "--decisions", b.m.ov.decisions})
	if err == nil || strings.Contains(err.Error(), typed) {
		t.Errorf("err = %v", err)
	}
	b.m.ovFiles(true)
	b.later(time.Hour)
	seen := []string{b.m.Snapshot()}
	h.mu.Lock()
	seen = append(seen, h.calls...)
	h.mu.Unlock()
	files := 0
	if err := filepath.WalkDir(b.dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		body, err := os.ReadFile(p)
		files, seen = files+1, append(seen, string(body))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if files == 0 {
		t.Fatal("no file looked at")
	}
	for _, s := range seen {
		if strings.Contains(s, typed) {
			t.Errorf("the typed value is in %q", s)
		}
	}
}

// One herdr error neither drops the row nor starts the mail's grace over.
func TestPromptBesideOutlivesAFailedRead(t *testing.T) {
	for _, fail := range []string{"pane read p3", "pane list"} {
		t.Run(fail, func(t *testing.T) {
			h := &besideHerdr{screen: "Password: "}
			b := newBeside(t, h, "")
			problems := func() (out []string) {
				for _, p := range b.m.watch.problems {
					if strings.Contains(p.Text, besideRow) {
						out = append(out, p.Since.String())
					}
				}
				return out
			}
			b.later(0)
			b.later(3 * time.Minute)
			since := problems()
			if len(since) != 1 || len(b.told()) != 1 {
				t.Fatalf("problems = %q, mails = %q", since, b.told())
			}
			h.fail = fail
			b.later(time.Minute)
			if s := b.m.Snapshot(); !strings.Contains(s, besideRow) {
				t.Errorf("a failed read dropped the row:\n%s", s)
			}
			if got := problems(); !slices.Equal(got, since) {
				t.Errorf("problems = %q, want %q", got, since)
			}
			h.fail = ""
			b.later(time.Minute)
			b.later(3 * time.Minute)
			if got := b.told(); len(got) != 1 {
				t.Errorf("mails = %q", got)
			}
			h.screen = "❯ "
			b.later(time.Minute)
			if s := b.m.Snapshot(); strings.Contains(s, besideRow) {
				t.Errorf("answered, yet listed:\n%s", s)
			}
			if got := problems(); len(got) != 0 {
				t.Errorf("answered, yet a problem: %q", got)
			}
		})
	}
}

// `waiting add` reads the tab it was given, no other.
func TestWaitingAddReadsOnlyItsTab(t *testing.T) {
	h := &besideHerdr{screen: "Password: "}
	b := newBoard(t, cmdHerdr{})
	b.c.Herdr = nilsson.Herdr{Run: func(cx context.Context, args ...string) ([]byte, error) {
		switch strings.Join(args, " ") {
		case "tab list --workspace w":
			return []byte(`{"result":{"tabs":[{"tab_id":"w:t2","label":"[2] kid-a","agent_status":"working"},` +
				`{"tab_id":"w:t3","label":"[3] wizard: keys","agent_status":"working"}]}}`), nil
		case "pane list":
			h.calls = append(h.calls, "pane list")
			return []byte(`{"result":{"panes":[{"pane_id":"p2","tab_id":"w:t2","agent":"pi"},{"pane_id":"p3","tab_id":"w:t2"},` +
				`{"pane_id":"p1","tab_id":"w:t1"},{"pane_id":"p4","tab_id":"w:t3"}]}}`), nil
		}
		return h.run(cx, args...)
	}}
	if err := b.run("waiting", "add", "--tab", "kid-a", "--action", "Sign"); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"p1", "p4"} {
		if h.has("pane read " + p) {
			t.Errorf("read pane %s of another tab: %q", p, h.calls)
		}
	}
}
