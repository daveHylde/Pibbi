package dash

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
)

// No test reads the developer's own state.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "dash-state-")
	if err != nil {
		panic(err)
	}
	os.Setenv("XDG_STATE_HOME", dir)
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

func writeState(t *testing.T, name, content string) {
	t.Helper()
	p := filepath.Join(stateDir(), name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// restartTest is a board asked to restart by this process, its rounds ending
// with err; typing runs while they end.
func restartTest(t *testing.T, err error) (m *Model, resumed *int) {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	m = New(nil, "o/r", "", "")
	resumed = new(int)
	m.StopRounds = func(context.Context) error { return err }
	m.ResumeRounds = func() { *resumed++ }
	return m, resumed
}

func ask(t *testing.T, by int, expires time.Time) {
	t.Helper()
	writeState(t, fmt.Sprintf("quit/%d.json", os.Getpid()),
		fmt.Sprintf(`{"id":"a1","pid":%d,"by":%d,"expires":%d}`, os.Getpid(), by, expires.UnixMilli()))
}

func answer(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(stateDir(), "quit", fmt.Sprintf("%d.answer.json", os.Getpid())))
	if errors.Is(err, os.ErrNotExist) {
		return ""
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// finish runs what restartCmd started and reports whether the board quits.
func finish(m *Model, cmd tea.Cmd) bool {
	_, next := m.Update(cmd())
	if next == nil {
		return false
	}
	_, quit := next().(tea.QuitMsg)
	return quit
}

func TestRestartQuitsOnceTheRoundsEnded(t *testing.T) {
	m, resumed := restartTest(t, nil)
	ask(t, os.Getpid(), time.Now().Add(time.Minute))
	cmd := m.restartCmd()
	if cmd == nil || answer(t) != "" {
		t.Fatalf("cmd = %v, answer = %q before the rounds ended", cmd != nil, answer(t))
	}
	if m.restartCmd() != nil {
		t.Fatal("a second request was taken meanwhile")
	}
	if !finish(m, cmd) || answer(t) != `{"id":"a1","ok":true}` || *resumed != 0 {
		t.Fatalf("answer = %q, resumed = %d", answer(t), *resumed)
	}
}

func TestRestartHeldByUnsentText(t *testing.T) {
	m, _ := restartTest(t, nil)
	m.field.input.SetValue("half a sentence")
	ask(t, os.Getpid(), time.Now().Add(time.Minute))
	if m.restartCmd() != nil || answer(t) != `{"id":"a1","ok":false,"reason":"unsent text in the board's input field"}` {
		t.Fatalf("answer = %q", answer(t))
	}
}

func TestRestartHeldByWhatCameDuringTheRounds(t *testing.T) {
	for want, during := range map[string]func(m *Model){
		"unsent text in the board's input field":  func(m *Model) { m.field.input.SetValue("x") },
		"a dialog is open on the board":           func(m *Model) { m.ask(confirmAct{}) },
		"an action is still running on the board": func(m *Model) { m.busy = 1 },
	} {
		m, resumed := restartTest(t, nil)
		ask(t, os.Getpid(), time.Now().Add(time.Minute))
		cmd := m.restartCmd()
		during(m)
		if finish(m, cmd) || !strings.Contains(answer(t), want) || *resumed != 1 {
			t.Fatalf("answer = %q, resumed = %d, want %q", answer(t), *resumed, want)
		}
	}
}

func TestRestartNotWhenARoundRunsOnOrTheAskerIsGone(t *testing.T) {
	m, resumed := restartTest(t, errors.New("the merge train did not end its round in time"))
	ask(t, os.Getpid(), time.Now().Add(time.Minute))
	if finish(m, m.restartCmd()) || !strings.Contains(answer(t), "did not end its round") || *resumed != 1 {
		t.Fatalf("answer = %q", answer(t))
	}
	dead := exec.Command("true")
	if err := dead.Run(); err != nil {
		t.Fatal(err)
	}
	m, _ = restartTest(t, nil)
	ask(t, dead.Process.Pid, time.Now().Add(time.Minute))
	if finish(m, m.restartCmd()) || !strings.Contains(answer(t), "is gone") {
		t.Fatalf("answer = %q", answer(t))
	}
}

func TestRestartDropsAnExpiredRequest(t *testing.T) {
	m, _ := restartTest(t, nil)
	ask(t, os.Getpid(), time.Now().Add(-time.Second))
	if m.restartCmd() != nil || answer(t) != "" {
		t.Fatalf("answer = %q", answer(t))
	}
}

// session publishes a live process's state (this one's), or with started "1" a gone one's.
func session(t *testing.T, file, name, loaded, started, reasons string) {
	t.Helper()
	if started == "" {
		started = startedAt(os.Getpid())
	}
	writeState(t, "sessions/"+file+".json", fmt.Sprintf(`{"pid":%d,"started":%q,"pane":"w1:%s","name":%q,"loaded":%q,"installed":"new","reasons":%s}`,
		os.Getpid(), started, file, name, loaded, reasons))
}

func rolloutText(m *Model) string {
	m.ovFiles(true)
	b := &ovBuilder{w: 100}
	m.rolloutRows(b)
	var out []string
	for _, r := range b.rows {
		for _, l := range r.lines {
			out = append(out, ansi.Strip(l))
		}
	}
	return strings.Join(out, "\n")
}

func TestBoardShowsTheRollout(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	m := New(nil, "o/r", filepath.Join(dir, "d.json"), filepath.Join(dir, "s.json"))
	if got := rolloutText(m); got != "" {
		t.Fatalf("with nothing to show: %q", got)
	}
	session(t, "1", "spec7-owner", "old", "", `["a subagent runs","unsent text"]`)
	session(t, "2", "", "old", "", `[]`)
	session(t, "3", "ask-refused", "old", "", `[]`)
	session(t, "4", "current", "new", "", `[]`)
	session(t, "5", "gone", "old", "1", `[]`)
	writeState(t, "rollout.json", `{"version":"abcdef012345","phase":"rest","sessions":{"ask-refused":{"pane":"w1:3","status":"refused","error":"unsent editor text"},"w1:2":{"pane":"w1:2","status":"restarting"}}}`)
	want := "Rollout · 3 sessions on old code\n  ask-refused  unsent editor text\n  spec7-owner  a subagent runs; unsent text\n  w1:2         restarting"
	if got := rolloutText(m); got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
	writeState(t, "rollout.json", `{"version":"abcdef012345","phase":"failed","error":"spec9-owner: it did not come back"}`)
	got := rolloutText(m)
	if !strings.Contains(got, "\nrollout of abcdef0 stopped: spec9-owner: it did not come back\n") || !strings.Contains(got, "w1:2         safe to restart") {
		t.Fatalf("got:\n%s", got)
	}
	full, _, _ := overviewTest(t) // the whole board, on its own state dir
	writeState(t, "rollout.json", `{"version":"abcdef012345","phase":"ci-red","error":"CI is red"}`)
	if out := full.Snapshot(); !strings.Contains(out, "## Rollout\nrollout of abcdef0 stopped: CI is red\n") {
		t.Fatalf("snapshot lacks it:\n%s", out)
	}
}

func TestAStoppedRolloutIsPingedOncePerVersion(t *testing.T) {
	b := newPingBoard(t)
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	stop := func(phase, version string) {
		writeState(t, "rollout.json", fmt.Sprintf(`{"version":%q,"phase":%q,"error":"spec9-owner: it did not come back. resume by hand: cd /x && pi\ntingfinn: the build of tingfinn failed"}`, version, phase))
		b.m.ov.rollout = loadRollout()
		b.after(time.Minute)
	}
	stop("ci-red", "abcdef012345")
	b.want()
	stop("failed", "abcdef012345")
	ping := "rollout of abcdef0 stopped --body spec9-owner: it did not come back; tingfinn: the build of tingfinn failed"
	b.want(ping)
	stop("failed", "abcdef012345")
	b.restart()
	b.after(time.Minute)
	b.want()
	b.h.fail = "notification show"
	stop("failed", "1234567890")
	b.notes()
	b.h.fail = ""
	b.after(time.Minute) // refused by herdr: not counted as sent
	b.want(strings.Replace(ping, "abcdef0", "1234567", 1))
}

func TestStateDirDefaultsUnderHome(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", "")
	t.Setenv("HOME", "/home/x")
	if got := stateDir(); got != "/home/x/.local/state/pibbi" {
		t.Fatal(got)
	}
}

func TestStartedAtOfAGoneProcess(t *testing.T) {
	cmd := exec.Command("true")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	// Ended but not reaped: a zombie, as good as gone.
	for end := time.Now().Add(5 * time.Second); startedAt(cmd.Process.Pid) != ""; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("still started")
		}
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if got := startedAt(cmd.Process.Pid); got != "" {
		t.Fatal(got)
	}
}

func TestBoardNamesASessionWithoutNameOrPaneByPID(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	writeState(t, "sessions/1.json", fmt.Sprintf(`{"pid":%d,"started":%q,"loaded":"old","installed":"new"}`, os.Getpid(), startedAt(os.Getpid())))
	if r := loadRollout(); len(r.old) != 1 || r.old[0].name != fmt.Sprintf("pid %d", os.Getpid()) {
		t.Fatalf("%+v", r.old)
	}
}

// Spec #585: a rollout that stopped in quiet hours, and still is, is told once
// after them.
func TestAStoppedRolloutWaitsForQuietHoursToEnd(t *testing.T) {
	b := newPingBoard(t)
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	b.quiet(`"23:00-08:00"`)
	writeState(t, "rollout.json", `{"version":"abcdef012345","phase":"failed","error":"it did not come back"}`)
	b.m.ov.rollout = loadRollout()
	b.at(11, "02:00:00")
	b.restart()
	b.m.ov.rollout = loadRollout()
	b.at(11, "07:59:59")
	b.want()
	b.at(11, "08:00:00")
	b.want("rollout of abcdef0 stopped --body it did not come back")
	b.at(11, "08:05:00")
	b.want()
}
