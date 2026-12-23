package dash

import (
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"

	"github.com/charmbracelet/bubbles/cursor"
	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// The board is how the user talks with herr-nilsson: an input field always on
// the screen above the status line, what was sent from it (or with M) under the
// row it is about, else beside the field, and his replies with it.

// field is the input field and the messages it shows.
type field struct {
	input textinput.Model
	on    bool // focused: every key is the field's
	// target is the row the draft is about, taken when the draft was begun, so
	// a refresh never moves it; general drops it (tab).
	target  nilsson.Target
	general bool

	msgs       nilsson.Messages
	stamp, err string
	beside     []string // the lines beside the field (ovRebuild)
}

func newField() field {
	in := textinput.New()
	in.Prompt = ""
	in.Cursor.SetMode(cursor.CursorStatic)
	return field{input: in}
}

// messagesPath is the messages file beside the decisions file; "" = none.
func messagesPath(decisions string) string { return sidePath(decisions, ".messages.json") }

// msgFiles re-reads the messages file when it changed (or with force) and
// reports whether it did.
func (m *Model) msgFiles(force bool) bool {
	path := messagesPath(m.ov.decisions)
	if path == "" {
		return false
	}
	s := nilsson.Stamp(path)
	if !force && s == m.field.stamp {
		return false
	}
	m.field.stamp, m.field.err = s, ""
	msgs, err := nilsson.LoadMessages(path)
	if err != nil {
		m.field.err = oneLine(err.Error())
	}
	m.field.msgs = msgs
	return true
}

// target is what r is about, kept with a message sent from it.
func target(r ovRow) nilsson.Target {
	t := nilsson.Target{Ref: rowRef(r), Machine: r.machine, PR: r.pr, Issue: r.issue, Agent: r.agent}
	if r.tab != nil {
		t.Tab = r.tab.Label
	}
	if r.wait != nil {
		t = nilsson.Target{Ref: t.Ref, Machine: r.wait.Machine, Tab: r.wait.Tab, Wait: r.wait.Text()}
	}
	if t.Ref == "" {
		return nilsson.Target{}
	}
	return t
}

// targetRow is the index of the row t is about; -1 when it is gone or t is
// general. A waiting item is its tab and text, anything else its PR, issue,
// kid or tab, the closest match first.
func targetRow(rows []ovRow, t nilsson.Target) int {
	if t.Ref == "" {
		return -1
	}
	row := func(is func(r ovRow) bool) int {
		return slices.IndexFunc(rows, func(r ovRow) bool { return r.sel && is(r) })
	}
	if t.Wait != "" {
		return row(func(r ovRow) bool {
			return r.wait != nil && r.wait.Tab == t.Tab && r.wait.Machine == t.Machine && r.wait.Text() == t.Wait
		})
	}
	// A line without an item first; else the issue's line, which may have one.
	// A spec's line is also about what its tickets have.
	preds := []func(r ovRow) bool{
		func(r ovRow) bool { return rowRef(r) == t.Ref },
		func(r ovRow) bool { return t.PR != 0 && r.pr == t.PR },
		func(r ovRow) bool { return t.Issue != 0 && r.issue == t.Issue },
		func(r ovRow) bool { return t.Agent != "" && r.agent == t.Agent && r.machine == t.Machine },
		func(r ovRow) bool {
			return t.PR == 0 && t.Issue == 0 && t.Tab != "" && r.tab != nil && r.tab.Label == t.Tab && r.machine == t.Machine
		},
	}
	for _, is := range preds {
		if i := row(func(r ovRow) bool { return r.wait == nil && (is(r) || slices.ContainsFunc(r.under, is)) }); i >= 0 {
			return i
		}
	}
	for _, is := range preds {
		if i := row(func(r ovRow) bool { return r.alt != "" && (is(r) || slices.ContainsFunc(r.under, is)) }); i >= 0 {
			return i
		}
	}
	return -1
}

// msgLines are msg and his reply, wrapped to w behind indent.
func msgLines(msg nilsson.Message, w int, indent string) []string {
	said, st := "you: "+oneLine(msg.Text), dim
	switch {
	case msg.Reply != "":
	case msg.Sent:
		said, st = said+" · unanswered", warnSt
	default:
		said, st = said+" · not confirmed sent", errSt
	}
	out := wrapLines(said, w, indent, indent+"  ", st)
	if msg.Reply != "" {
		out = append(out, wrapLines("herr-nilsson: "+msg.Reply, w, indent, indent+"  ", okSt)...)
	}
	return out
}

// placeMessages puts each message under the row it is about. The others go
// beside the field, newest last, and those that do not fit there are listed at
// the end of the board.
func (m *Model) placeMessages(w int) {
	m.field.beside = nil
	if m.field.err != "" {
		m.rows = append(m.rows, ovRow{key: "messages-err", lines: wrapLines(m.field.err, w, "", "  ", errSt)})
	}
	var loose []nilsson.Message
	for _, msg := range m.field.msgs.Items {
		if msg.Expired(m.now()) {
			continue
		}
		if i := targetRow(m.rows, msg.Target); i >= 0 {
			m.rows[i].notes = append(m.rows[i].notes, msgLines(msg, w, "    ")...)
		} else {
			loose = append(loose, msg)
		}
	}
	room := clamp((m.h-4)/3, 1, 10)
	n := len(loose)
	for n > 0 {
		l := msgLines(loose[n-1], w, "  ")
		if len(m.field.beside)+len(l) > room {
			break
		}
		m.field.beside = append(l, m.field.beside...)
		n--
	}
	if n > 0 && n == len(loose) { // the newest alone is too long: its start stays beside the field
		m.field.beside = msgLines(loose[n-1], w, "  ")[:room]
		m.field.beside[room-1] = ansi.Truncate(m.field.beside[room-1], max(1, w-1), "") + "…"
	}
	if n == 0 {
		return
	}
	b := &ovBuilder{w: w, rows: m.rows}
	b.head("Messages")
	for _, msg := range loose[:n] {
		b.rows = append(b.rows, ovRow{key: fmt.Sprintf("message:%d", msg.ID), lines: msgLines(msg, w, "  ")})
	}
	m.rows = b.rows
}

// draftTarget is what the draft is about.
func (f *field) draftTarget() nilsson.Target {
	if f.general {
		return nilsson.Target{}
	}
	return f.target
}

// targetLabel names the draft's target in at most about w columns.
func (m *Model) targetLabel(w int) string {
	t := m.field.draftTarget()
	if t.Ref == "" {
		return "general"
	}
	gone := ""
	if targetRow(m.rows, t) < 0 {
		gone = " · row gone"
	}
	return ansi.Truncate("about "+t.Ref, max(12, w-len(gone)), "…") + gone
}

// fieldView is the input field's line.
func (m *Model) fieldView() string {
	draft := m.field.input.Value()
	var s string
	switch {
	case m.field.on:
		s = titleSt.Render("› "+m.targetLabel(m.w/2)+":") + " " + m.field.input.View()
	case draft != "":
		s = "› w  " + m.targetLabel(m.w/2) + ": " + clean1(draft)
	default:
		s = "› w  " + dim.Render("write to herr-nilsson about the selected row")
	}
	return ansi.Truncate(s, m.w, "…")
}

// sizeField gives the input what the label leaves of the line.
func (m *Model) sizeField() {
	m.field.input.Width = max(8, m.w-lipgloss.Width("› "+m.targetLabel(m.w/2)+": ")-1)
}

// focusField starts typing: a new draft is about the selected row.
func (m *Model) focusField() tea.Cmd {
	if m.field.input.Value() == "" {
		r, _ := m.selected()
		m.field.target, m.field.general = target(r), false
	}
	m.field.on = true
	m.sizeField()
	return m.field.input.Focus()
}

// fieldUpdate is every key while the field is focused: enter sends, esc leaves
// with the draft kept, tab drops or takes back the row.
func (m *Model) fieldUpdate(msg tea.Msg) tea.Cmd {
	if k, ok := msg.(tea.KeyMsg); ok {
		switch k.String() {
		case "esc":
			m.field.on = false
			m.field.input.Blur()
			return nil
		case "tab":
			m.field.general = !m.field.general
			m.sizeField()
			return nil
		case "enter":
			body := strings.TrimSpace(m.field.input.Value())
			if body == "" {
				m.setStatus("empty message", true)
				return nil
			}
			if err := m.sendBoard(m.field.draftTarget(), body); err != nil {
				m.setStatus(oneLine(err.Error()), true)
				return nil
			}
			m.field.input.Reset()
			m.field.input.Blur()
			m.field.on = false
			return nil
		}
	}
	m.sizeField()
	var cmd tea.Cmd
	m.field.input, cmd = m.field.input.Update(msg)
	return cmd
}

// sendBoard puts the user's message about t into herr-nilsson's inbox, never
// into his pane, and keeps it on the board to show his reply. A failed send
// keeps and sends nothing. It only writes local files, so it runs on the UI
// goroutine: the draft is cleared only once the message is in.
func (m *Model) sendBoard(t nilsson.Target, body string) error {
	agent := m.nilssonAgent()
	text := body
	if t.Ref != "" {
		text = "user about " + t.Ref + "\n\n" + body
	}
	path := messagesPath(m.ov.decisions)
	deliver := func(text string) error {
		ok, err := nilsson.Send(agent, text)
		if err == nil && !ok {
			err = fmt.Errorf("%s has claimed no inbox", agent)
		}
		if err != nil {
			return fmt.Errorf("not sent: %w", err)
		}
		return nil
	}
	if path == "" { // no decisions file: nowhere to keep it or file a reply
		if err := deliver(text); err != nil {
			return err
		}
		m.setStatus("sent to "+agent, false)
		return nil
	}
	var id int
	if err := nilsson.EditMessages(path, m.now(), func(s *nilsson.Messages) error {
		id = s.Add(nilsson.Message{At: m.now().UTC(), Text: body, Target: t})
		return nil
	}); err != nil {
		return fmt.Errorf("not sent: %w", err)
	}
	// mark changes the stored message, or with drop removes it.
	mark := func(drop bool) error {
		return nilsson.EditMessages(path, m.now(), func(s *nilsson.Messages) error {
			i := slices.IndexFunc(s.Items, func(msg nilsson.Message) bool { return msg.ID == id })
			switch {
			case i >= 0 && drop:
				s.Items = slices.Delete(s.Items, i, i+1)
			case i >= 0:
				s.Items[i].Sent = true
			}
			return nil
		})
	}
	exe, err := os.Executable()
	if err != nil {
		exe = "tingfinn" // coverage-ignore: the running binary has a path
	} // coverage-ignore: the running binary has a path
	err = deliver(fmt.Sprintf("%s\n\n(board message %d from the user; answer on the board: %s reply --decisions %s --id %d --text '<short reply>')",
		text, id, shellQuote(exe), shellQuote(m.ov.decisions), id))
	if err != nil {
		err = errors.Join(err, mark(true))
	} else {
		err = mark(false)
		m.setStatus("sent to "+agent, false)
	}
	m.msgFiles(true)
	m.ovRebuild()
	return err
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
