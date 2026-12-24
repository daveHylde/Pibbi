package dash

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// say types text into the field and sends it.
func say(t *testing.T, m *Model, text string) {
	t.Helper()
	key(t, m, "w")
	key(t, m, text)
	key(t, m, "enter")
}

// inbox is the one message in box.
func inbox(t *testing.T, box string) string {
	t.Helper()
	got, _ := filepath.Glob(filepath.Join(box, "new", "*.msg"))
	if len(got) != 1 {
		t.Fatalf("inbox %s holds %v", box, got)
	}
	b, err := os.ReadFile(got[0])
	if err != nil {
		t.Fatal(err)
	}
	os.Remove(got[0])
	return string(b)
}

// reply runs the reply command as herr-nilsson would, and lets the board see it.
func reply(t *testing.T, m *Model, id, text string) (string, error) {
	t.Helper()
	c := Commands{Now: m.now}
	out, err := c.Run(context.Background(), []string{"reply", "--decisions", m.ov.decisions, "--id", id, "--text", text})
	m.ovFiles(false)
	m.ovRebuild()
	return out, err
}

// after is what the screen shows below the first line holding s.
func after(t *testing.T, screen, s string) string {
	t.Helper()
	i := strings.Index(screen, s)
	if i < 0 {
		t.Fatalf("screen lacks %q:\n%s", s, screen)
	}
	_, rest, _ := strings.Cut(screen[i:], "\n")
	return rest
}

func nextLine(t *testing.T, screen, s string) string {
	t.Helper()
	l, _, _ := strings.Cut(after(t, screen, s), "\n")
	return l
}

// The field is on the screen at any size, above the status line, and the rows
// still fit and scroll to the cursor.
func TestFieldAlwaysVisible(t *testing.T) {
	m, _, _ := overviewTest(t)
	for _, size := range [][2]int{{120, 60}, {60, 12}, {40, 8}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		key(t, m, "G")
		lines := strings.Split(ansi.Strip(m.View()), "\n")
		if len(lines) != size[1] {
			t.Errorf("%v: %d lines:\n%s", size, len(lines), strings.Join(lines, "\n"))
		}
		if f := lines[len(lines)-2]; !strings.HasPrefix(f, "› w ") {
			t.Errorf("%v: no field above the status line: %q", size, f)
		}
		for _, l := range lines {
			if ansi.StringWidth(l) > size[0] {
				t.Errorf("%v: line too wide: %q", size, l)
			}
		}
		if s := screenText(m); !strings.Contains(s, "Orphan") && !strings.Contains(s, "#9 Untr") {
			t.Errorf("%v: G did not scroll to the last row:\n%s", size, s)
		}
	}
}

// While typing no board key fires; Esc keeps the draft.
func TestFieldTakesTheKeys(t *testing.T) {
	m, _, h := overviewTest(t)
	selectRow(t, m, "#5 Overview tab")
	cur, calls := m.cur, len(h.calls)
	key(t, m, "w")
	for _, k := range []string{"q", "M", "t", "a", "j", "G", "r", "?", "x"} {
		_, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)})
		if cmd != nil && !isTimer(cmd) {
			if _, quit := cmd().(tea.QuitMsg); quit {
				t.Fatalf("%s quit while typing", k)
			}
		}
	}
	if m.modal != nil || m.cur != cur || len(h.calls) != calls {
		t.Errorf("a board key fired: modal %v, cursor %d->%d, calls %v", m.modal, cur, m.cur, h.calls[calls:])
	}
	key(t, m, "esc")
	if s := screenText(m); !strings.Contains(s, "qMtajGr?x") || !strings.Contains(s, "about waiting item ▶ kid-a (approve the schema)") {
		t.Errorf("Esc lost the draft:\n%s", s)
	}
	key(t, m, "j")
	if m.cur == cur {
		t.Error("board keys stay dead after Esc")
	}
	key(t, m, "w")
	key(t, m, "!")
	if s := screenText(m); !strings.Contains(s, "qMtajGr?x!") {
		t.Errorf("the draft did not go on:\n%s", s)
	}
}

// A message about the selected row goes into herr-nilsson's inbox with its id
// and the reply command; it shows unanswered under the row, then his reply.
func TestFieldShowsItsKeysWhileTyping(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})
	selectRow(t, m, "#5 Overview tab")
	key(t, m, "w")
	for _, want := range []string{"enter send · tab general · esc keep draft", "enter send · tab about the row · esc keep draft"} {
		if s := m.statusLine(); !strings.Contains(s, want) || strings.Contains(s, "q quit") {
			t.Errorf("status line while typing: %q, want %q", s, want)
		}
		key(t, m, "tab")
	}
	key(t, m, "esc")
	if s := m.statusLine(); strings.Contains(s, "keep draft") {
		t.Errorf("the field's keys stay after esc: %q", s)
	}
}

func TestFieldMessageAboutRow(t *testing.T) {
	m, _, h := overviewTest(t)
	box := claimBox(t, "herr-nilsson-r")
	selectRow(t, m, "#5 Overview tab")
	key(t, m, "w")
	if s := screenText(m); !strings.Contains(s, "› about waiting item ▶ kid-a (approve the schema)") {
		t.Errorf("the field does not show the row:\n%s", s)
	}
	key(t, m, "why red?")
	key(t, m, "enter")
	got := inbox(t, box)
	if !strings.HasPrefix(got, "user about waiting item ▶ kid-a (approve the schema)\n\nwhy red?\n\n") {
		t.Errorf("message = %q", got)
	}
	for _, want := range []string{"board message 1", " reply --decisions '" + m.ov.decisions + "' --id 1 --text '"} {
		if !strings.Contains(got, want) {
			t.Errorf("message lacks %q: %q", want, got)
		}
	}
	if h.has("agent prompt") {
		t.Errorf("typed into a pane: %v", h.calls)
	}
	s := screenText(m)
	if strings.Count(s, "why red?") != 1 || !strings.Contains(nextLine(t, s, "▶1     #5 Overview tab"), "you: why red? · unanswered") {
		t.Errorf("not under its row, unanswered:\n%s", s)
	}
	if _, err := reply(t, m, "1", "a flaky test,\nrerunning"); err != nil {
		t.Fatal(err)
	}
	s = screenText(m)
	rest := after(t, s, "▶1     #5 Overview tab")
	if !strings.Contains(rest, "herr-nilsson: a flaky test, rerunning") || strings.Contains(s, "unanswered") {
		t.Errorf("reply not under its row:\n%s", s)
	}
	// The same after a restart.
	m2 := New(m.c, "o/r", m.ov.decisions, m.ov.sessions)
	m2.herdr = m.herdr
	m2.Update(tea.WindowSizeMsg{Width: 120, Height: 60})
	drive(t, m2, m2.Init())
	if s := screenText(m2); !strings.Contains(s, "herr-nilsson: a flaky test, rerunning") {
		t.Errorf("reply lost over a restart:\n%s", s)
	}
}

// Tab drops the row from the draft; a reply to a general message shows beside
// the field.
func TestFieldGeneralMessage(t *testing.T) {
	m, _, _ := overviewTest(t)
	box := claimBox(t, "herr-nilsson-r")
	selectRow(t, m, "#5 Overview tab")
	key(t, m, "w")
	key(t, m, "tab")
	if s := screenText(m); !strings.Contains(s, "› general") {
		t.Errorf("tab did not drop the row:\n%s", s)
	}
	key(t, m, "tab")
	if s := screenText(m); !strings.Contains(s, "› about waiting item ▶ kid-a (approve the schema)") {
		t.Errorf("tab did not take the row back:\n%s", s)
	}
	key(t, m, "tab")
	key(t, m, "how is it going?")
	key(t, m, "enter")
	if got := inbox(t, box); !strings.HasPrefix(got, "how is it going?\n\n(board message 1") {
		t.Errorf("message = %q", got)
	}
	if _, err := reply(t, m, "1", "well"); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(screenText(m), "\n")
	n := len(lines)
	if !strings.Contains(lines[n-3], "herr-nilsson: well") || !strings.Contains(lines[n-4], "you: how is it going?") {
		t.Errorf("reply not beside the field:\n%s", strings.Join(lines, "\n"))
	}
}

// A refresh that moves or removes rows never redirects a draft; a reply whose
// row is gone shows beside the field.
func TestFieldTargetIsFixed(t *testing.T) {
	m, _, _ := overviewTest(t)
	box := claimBox(t, "herr-nilsson-r")
	selectRow(t, m, "#5 Overview tab")
	key(t, m, "w")
	key(t, m, "which ")
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "kid-a", What: "rotate the keys"}}
	m.ovRebuild()
	key(t, m, "schema?")
	key(t, m, "esc")
	selectRow(t, m, "#5 Overview tab")
	key(t, m, "w")
	if s := screenText(m); !strings.Contains(s, "about waiting item ▶ kid-a (approve the schema)") || !strings.Contains(s, "row gone") {
		t.Errorf("the draft moved to another row:\n%s", s)
	}
	key(t, m, "enter")
	if got := inbox(t, box); !strings.HasPrefix(got, "user about waiting item ▶ kid-a (approve the schema)\n\nwhich schema?") {
		t.Errorf("message = %q", got)
	}
	if _, err := reply(t, m, "1", "the orders one"); err != nil {
		t.Fatal(err)
	}
	s := screenText(m)
	lines := strings.Split(s, "\n")
	if !strings.Contains(strings.Join(lines[len(lines)-6:], "\n"), "herr-nilsson: the orders one") {
		t.Errorf("reply to a gone row is not beside the field:\n%s", s)
	}
}

// A send that fails keeps the text, says why, and stores and types nothing; it
// goes once when sent again.
func TestFieldFailedSend(t *testing.T) {
	m, _, h := overviewTest(t)
	m.cur = -1
	say(t, m, "hold the train")
	s := screenText(m)
	for _, want := range []string{"hold the train", "herr-nilsson-r has claimed no inbox"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	if h.has("agent prompt") || strings.Contains(s, "unanswered") {
		t.Errorf("sent or stored anyway: %v\n%s", h.calls, s)
	}
	box := claimBox(t, "herr-nilsson-r")
	key(t, m, "enter") // the field is still focused
	if got := inbox(t, box); !strings.HasPrefix(got, "hold the train\n\n(board message ") {
		t.Errorf("message = %q", got)
	}
	if n := strings.Count(screenText(m), "hold the train"); n != 1 {
		t.Errorf("shown %d times:\n%s", n, screenText(m))
	}
}

// M sends the same way, so it is recorded and can be answered; when it fails its
// text stays in the box.
func TestMessageKeyIsTheSamePath(t *testing.T) {
	m, _, _ := overviewTest(t)
	selectRow(t, m, "#5 Overview tab")
	key(t, m, "M")
	key(t, m, "why red?")
	key(t, m, "ctrl+s")
	if s := screenText(m); m.modal == nil || !strings.Contains(s, "why red?") || !strings.Contains(s, "claimed no inbox") {
		t.Errorf("the failed M lost its text:\n%s", s)
	}
	box := claimBox(t, "herr-nilsson-r")
	key(t, m, "ctrl+s")
	if got := inbox(t, box); !strings.HasPrefix(got, "user about waiting item ▶ kid-a (approve the schema)") || !strings.Contains(got, "--id ") {
		t.Errorf("message = %q", got)
	}
	if s := screenText(m); m.modal != nil || !strings.Contains(s, "you: why red? · unanswered") {
		t.Errorf("M's message is not on the board:\n%s", s)
	}
}

// A message stored but not confirmed sent (the board died in between) stays on
// the board, marked, and is never sent again by itself.
func TestFieldUnconfirmedSend(t *testing.T) {
	m, _, h := overviewTest(t)
	box := claimBox(t, "herr-nilsson-r")
	err := nilsson.EditMessages(sidePath(m.ov.decisions, ".messages.json"), m.now(), func(s *nilsson.Messages) error {
		s.Add(nilsson.Message{At: m.now(), Text: "did you get this?"})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	m2 := New(m.c, "o/r", m.ov.decisions, m.ov.sessions)
	m2.herdr = m.herdr
	m2.Update(tea.WindowSizeMsg{Width: 120, Height: 60})
	drive(t, m2, m2.Init())
	drive(t, m2, m2.ovOnTick())
	if s := screenText(m2); !strings.Contains(s, "you: did you get this? · not confirmed sent") {
		t.Errorf("not shown:\n%s", s)
	}
	if got, _ := filepath.Glob(filepath.Join(box, "new", "*.msg")); len(got) != 0 || h.has("agent prompt") {
		t.Errorf("sent again: %v %v", got, h.calls)
	}
}

// The reply command refuses what it cannot file, and an agent's text cannot
// drive the terminal or pass the pane's width.
func TestReplyCommand(t *testing.T) {
	m, _, _ := overviewTest(t)
	claimBox(t, "herr-nilsson-r")
	m.cur = -1
	say(t, m, "status?")
	for _, c := range []struct{ id, text, want string }{
		{"7", "yes", "no board message 7 (unanswered: 1)"},
		{"1", " \x1b[2J ", "needs --text"},
		{"0", "yes", "needs --id"},
		{"1", strings.Repeat("x", 1001), "at most 1000"},
	} {
		if _, err := reply(t, m, c.id, c.text); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("reply %s %.20q: %v, want %q", c.id, c.text, err, c.want)
		}
	}
	m.Update(tea.WindowSizeMsg{Width: 40, Height: 30})
	out, err := reply(t, m, "1", "\x1b[31mred\x1b]0;title\x07 alert\r\x00 "+strings.Repeat("long ", 30))
	if err != nil || out != "reply: done" {
		t.Fatal(out, err)
	}
	view := m.View()
	for _, bad := range []string{"\x1b[31mred", "\x1b]0;", "\x07", "\x00", "\r"} {
		if strings.Contains(view, bad) {
			t.Errorf("view holds %q", bad)
		}
	}
	for _, l := range strings.Split(ansi.Strip(view), "\n") {
		if ansi.StringWidth(l) > 40 {
			t.Errorf("too wide: %q", l)
		}
	}
	if s := screenText(m); !strings.Contains(s, "red alert long") {
		t.Errorf("reply not shown:\n%s", s)
	}
}

// Messages that do not fit beside the field are No issue lines;
// an answered one leaves a day after its reply.
func TestFieldOverflowAndAge(t *testing.T) {
	m, _, _ := overviewTest(t)
	claimBox(t, "herr-nilsson-r")
	m.Update(tea.WindowSizeMsg{Width: 100, Height: 12})
	for _, q := range []string{"first?", "second?", "third?"} {
		m.cur = -1
		say(t, m, q)
	}
	if _, err := reply(t, m, "1", "one"); err != nil {
		t.Fatal(err)
	}
	s := strings.Join(section(m.rows, "Priority board"), "\n") + screenText(m)
	for _, want := range []string{"No issue", "first?", "herr-nilsson: one", "third?"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	later := m.now().Add(25 * time.Hour)
	m.now = func() time.Time { return later }
	m.Update(tea.WindowSizeMsg{Width: 100, Height: 60})
	s = screenText(m)
	if strings.Contains(s, "first?") || !strings.Contains(s, "second?") {
		t.Errorf("after a day the answered one stays or an unanswered one left:\n%s", s)
	}
}

// An empty field sends nothing, a paste lands in the focused field, and a
// messages file that cannot be read shows and stops the send with the text kept.
func TestFieldRefusals(t *testing.T) {
	m, _, _ := overviewTest(t)
	box := claimBox(t, "herr-nilsson-r")
	m.cur = -1
	say(t, m, " ")
	if s := screenText(m); !strings.Contains(s, "empty message") {
		t.Errorf("empty message not refused:\n%s", s)
	}
	m.Update(struct{}{}) // any other message goes to the focused field
	m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(" two\nlines"), Paste: true})
	if s := screenText(m); !strings.Contains(s, "two lines") {
		t.Errorf("paste lost:\n%s", s)
	}
	path := sidePath(m.ov.decisions, ".messages.json")
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(false)
	m.ovRebuild()
	key(t, m, "enter")
	s := screenText(m)
	for _, want := range []string{"o_r.messages.json: unexpected end", "✗ not sent:", "two lines"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	if got, _ := filepath.Glob(filepath.Join(box, "new", "*.msg")); len(got) != 0 {
		t.Errorf("sent: %v", got)
	}
}

// Without a decisions file there is nowhere to keep a message: it is sent
// without a reply command, and a failed send still says so.
func TestMessageWithoutDecisionsFile(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ov.decisions = ""
	m.ovFiles(true)
	m.ovRebuild()
	m.cur = -1
	say(t, m, "hello")
	if s := screenText(m); !strings.Contains(s, "claimed no inbox") {
		t.Errorf("failed send not shown:\n%s", s)
	}
	box := claimBox(t, m.nilssonAgent())
	key(t, m, "enter")
	if got := inbox(t, box); got != "hello" {
		t.Errorf("message = %q", got)
	}
}

// A newest message too long to stand beside the field is cut there and listed
// in full under No issue.
func TestFieldLongReply(t *testing.T) {
	m, _, _ := overviewTest(t)
	claimBox(t, "herr-nilsson-r")
	m.cur = -1
	say(t, m, "why?")
	m.Update(tea.WindowSizeMsg{Width: 40, Height: 10})
	if _, err := reply(t, m, "1", strings.Repeat("because ", 40)+"the end"); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(screenText(m), "\n")
	if len(lines) != 10 || !strings.HasSuffix(lines[7], "…") {
		t.Errorf("not cut beside the field:\n%s", strings.Join(lines, "\n"))
	}
	if s := strings.Join(section(m.rows, "Priority board"), "\n"); !strings.Contains(s, "the end") {
		t.Errorf("not listed in full:\n%s", s)
	}
}

// A reply that cannot be filed says why.
func TestReplyRefused(t *testing.T) {
	dir := t.TempDir()
	d := filepath.Join(dir, "o_r.decisions.json")
	c := Commands{Now: time.Now}
	for _, x := range []struct {
		args []string
		want string
	}{
		{[]string{"--nope"}, "flag provided but not defined"},
		{[]string{"--decisions", d, "--id", "1", "--text", "a", "b"}, `unexpected "b"`},
		{[]string{"--id", "1", "--text", "a"}, "needs --decisions"},
		{[]string{"--decisions", d, "--id", "1", "--text", "a"}, "unanswered: none"},
		{[]string{"--decisions", filepath.Join(dir, "gone", "d.json"), "--id", "1", "--text", "a"}, "no such file"},
	} {
		if _, err := c.Run(context.Background(), append([]string{"reply"}, x.args...)); err == nil || !strings.Contains(err.Error(), x.want) {
			t.Errorf("reply %v: %v, want %q", x.args, err, x.want)
		}
	}
	if !IsCommand("reply") {
		t.Error("reply is not a command")
	}
}

// A message about a kid or a bare tab stays with it when its row reads
// differently, on its own machine only.
func TestTargetRow(t *testing.T) {
	tab := &nilsson.Tab{Label: "kid-b"}
	rows := []ovRow{
		{sel: true, agent: "kid-a", lines: []string{"kid-a now idle"}},
		{sel: true, tab: tab, lines: []string{"kid-b now done"}},
	}
	for _, c := range []struct {
		t    nilsson.Target
		want int
	}{
		{nilsson.Target{Ref: "kid kid-a (working)", Agent: "kid-a"}, 0},
		{nilsson.Target{Ref: "tab [2] kid-b (working)", Tab: "kid-b"}, 1},
		{nilsson.Target{Ref: "tab [2] kid-b on vm (working)", Tab: "kid-b", Machine: "vm"}, -1},
		{nilsson.Target{}, -1},
	} {
		if got := targetRow(rows, c.t); got != c.want {
			t.Errorf("targetRow(%+v) = %d, want %d", c.t, got, c.want)
		}
	}
}
