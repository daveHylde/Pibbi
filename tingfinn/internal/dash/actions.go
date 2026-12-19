package dash

import (
	"context"
	"fmt"
	"strings"

	"github.com/charmbracelet/bubbles/textarea"
	tea "github.com/charmbracelet/bubbletea"
)

// action is a key acting on the selected row (or on none, when noRow).
type action struct {
	key, hint, label string
	noRow            bool
	when             func(r ovRow) bool
	run              func(m *Model, r ovRow) tea.Cmd
}

// confirmAct is a write: prompt asks first, busy shows while it runs, done on
// success. With quit, yes quits tingfinn instead.
type confirmAct struct {
	prompt, busy, done string
	run                func(context.Context) error
	quit               bool
}

// mergeModeCurrent marks the current merge mode in the picker.
const mergeModeCurrent = " (current)"

var actions = []action{
	{key: "e", hint: "enqueue", label: "Enqueue the PR on the merge train (asks herr-nilsson)",
		when: func(r ovRow) bool { return r.pr != 0 && !r.queued },
		run: func(m *Model, r ovRow) tea.Cmd {
			agent, tell := m.nilssonTeller()
			m.ask(confirmAct{prompt: fmt.Sprintf("Ask %s to queue #%d?", agent, r.pr),
				busy: "asking " + agent, done: fmt.Sprintf("asked %s to queue #%d", agent, r.pr),
				run: func(cx context.Context) error { return tell(cx, fmt.Sprintf("user: enqueue #%d", r.pr)) }})
			return nil
		}},
	{key: "x", hint: "dequeue", label: "Dequeue the PR (auto-merge off), then tell herr-nilsson",
		when: func(r ovRow) bool { return r.pr != 0 && r.queued },
		run: func(m *Model, r ovRow) tea.Cmd {
			agent, tell := m.nilssonTeller()
			m.ask(confirmAct{prompt: fmt.Sprintf("Pull #%d off the train (auto-merge off)?", r.pr),
				busy: "dequeuing", done: fmt.Sprintf("dequeued #%d; told %s", r.pr, agent),
				run: func(cx context.Context) error {
					if err := m.c.PRDisableAutoMerge(cx, r.pr); err != nil {
						return err
					}
					if err := tell(cx, fmt.Sprintf("user: dequeued #%d", r.pr)); err != nil {
						return fmt.Errorf("dequeued #%d, but telling %s failed: %w", r.pr, agent, err)
					}
					return nil
				}})
			return nil
		}},
	{key: "a", hint: "answer", label: "Answer the waiting item (to herr-nilsson)",
		when: func(r ovRow) bool { return r.wait != nil },
		run: func(m *Model, r ovRow) tea.Cmd {
			agent, tell := m.nilssonTeller()
			w := *r.wait
			return m.compose("Answer: "+clean1(w.What), func(body string) tea.Cmd {
				text := fmt.Sprintf("user answers ▶ %s: %s\n\n%s", w.Tab, w.What, body)
				return m.act(confirmAct{busy: "sending answer", done: "answer sent to " + agent,
					run: func(cx context.Context) error { return tell(cx, text) }})
			})
		}},
	{key: "m", hint: "message kid", label: "Message the selected kid",
		when: func(r ovRow) bool { return r.agent != "" },
		run: func(m *Model, r ovRow) tea.Cmd {
			return m.compose("Message "+clean1(r.agent), func(body string) tea.Cmd {
				return m.act(confirmAct{busy: "sending", done: "sent to " + clean1(r.agent),
					run: func(cx context.Context) error { return m.herdr.Prompt(cx, r.machine, r.agent, body) }})
			})
		}},
	{key: "M", hint: "message lille-gubben", label: "Message lille-gubben about the selected row (it names the row)", noRow: true,
		run: func(m *Model, _ ovRow) tea.Cmd { return m.messageAbout(m.lilleGubbenTeller()) }},
	{key: "N", hint: "message herr-nilsson", label: "Message herr-nilsson about the selected row (it names the row)", noRow: true,
		run: func(m *Model, _ ovRow) tea.Cmd { return m.messageAbout(m.nilssonTeller()) }},
	{key: "t", hint: "merge mode", label: "Set the merge mode (tells herr-nilsson)", noRow: true,
		run: func(m *Model, _ ovRow) tea.Cmd {
			agent, tell := m.nilssonTeller()
			cur := ""
			if m.ov.doc != nil {
				cur = m.ov.doc.MergeMode.Mode
			}
			p := &pickerModal{title: "Merge mode"}
			for i, o := range []string{"all", "safe-only", "none"} {
				if o == cur {
					o += mergeModeCurrent
					p.cur = i
				}
				p.options = append(p.options, o)
			}
			p.submit = func(picked string) tea.Cmd {
				mode := strings.TrimSuffix(picked, mergeModeCurrent)
				m.ask(confirmAct{prompt: fmt.Sprintf("Tell %s merge mode %s?", agent, mode),
					busy: "telling " + agent, done: fmt.Sprintf("told %s merge mode %s", agent, mode),
					run: func(cx context.Context) error { return tell(cx, "user: merge mode "+mode) }})
				return nil
			}
			m.modal = p
			return nil
		}},
}

// messageAbout opens a message to agent; with a row selected, the message starts
// with `user about <rowRef>` so agent knows which task the user means.
func (m *Model) messageAbout(agent string, tell func(context.Context, string) error) tea.Cmd {
	title, ref := "Message "+agent, ""
	if r, ok := m.selected(); ok {
		ref = rowRef(r)
	}
	if ref != "" {
		title += " about " + ref
	}
	return m.compose(title, func(body string) tea.Cmd {
		text := body
		if ref != "" {
			text = "user about " + ref + "\n\n" + body
		}
		return m.act(confirmAct{busy: "sending", done: "sent to " + agent,
			run: func(cx context.Context) error { return tell(cx, text) }})
	})
}

// rowRef names the row a message to herr-nilsson or lille-gubben is about: what it is (a
// waiting item, PR, issue, kid or tab, with its machine) and the row as shown.
// "" for a row that is none of these.
func rowRef(r ovRow) string {
	var what string
	switch {
	case r.wait != nil:
		what = "waiting item ▶ " + r.wait.Tab
	case r.pr != 0:
		what = fmt.Sprintf("PR #%d", r.pr)
	case r.issue != 0:
		what = fmt.Sprintf("issue #%d", r.issue)
	case r.agent != "":
		what = "kid " + r.agent
	case r.tab != nil:
		what = fmt.Sprintf("tab [%d] %s", r.tab.Pos, r.tab.Label)
	default:
		return ""
	}
	if r.machine != "" {
		what += " on " + r.machine
	}
	return clean1(what) + " (" + oneLine(clean1(strings.Join(r.lines, " "))) + ")"
}

// actions lists the keys that apply to the selected row, plus the row-less ones.
func (m *Model) actions() []action {
	r, ok := m.selected()
	var out []action
	for _, a := range actions {
		if a.noRow || ok && a.when(r) {
			out = append(out, a)
		}
	}
	return out
}

// modal is an overlay that owns the keyboard while m.modal is set; it closes
// itself by setting m.modal = nil, before running callbacks so they may open
// another modal.
type modal interface {
	update(m *Model, msg tea.Msg) tea.Cmd
	view(m *Model) string
}

// helpModal shows the keys; any key closes it.
type helpModal struct{}

func (helpModal) update(m *Model, msg tea.Msg) tea.Cmd {
	if _, ok := msg.(tea.KeyMsg); ok {
		m.modal = nil
	}
	return nil
}

func (helpModal) view(*Model) string {
	lines := []string{titleSt.Render("Keys"), "",
		"j/k ↑↓  move · g/G  top/bottom · ctrl+d/u  page",
		"enter/l  focus the tab in herdr, or open the PR or issue in the browser",
		"r  reload now · q  quit (stops the merge train this dashboard runs) · ctrl+c  quit without asking", ""}
	for _, a := range actions {
		lines = append(lines, fmt.Sprintf("%s  %s", bold.Render(a.key), a.label))
	}
	return strings.Join(lines, "\n")
}

// confirmModal runs a on y; n, esc or q cancel. Enter is ignored on purpose.
type confirmModal struct{ a confirmAct }

func (c *confirmModal) update(m *Model, msg tea.Msg) tea.Cmd {
	k, ok := msg.(tea.KeyMsg)
	if !ok {
		return nil
	}
	switch k.String() {
	case "y", "Y":
		m.modal = nil
		if c.a.quit {
			return tea.Quit
		}
		return m.act(c.a)
	case "n", "N", "esc", "q":
		m.modal = nil
		m.setStatus("cancelled", false)
	}
	return nil
}

func (c *confirmModal) view(*Model) string {
	return warnSt.Bold(true).Render(c.a.prompt) + dim.Render("  (y/n)")
}

// pickerModal picks one of options: ↑↓ move, enter picks, esc cancels.
type pickerModal struct {
	title   string
	options []string
	cur     int
	submit  func(string) tea.Cmd
}

func (p *pickerModal) update(m *Model, msg tea.Msg) tea.Cmd {
	k, ok := msg.(tea.KeyMsg)
	if !ok {
		return nil
	}
	switch k.String() {
	case "esc", "q":
		m.modal = nil
	case "up", "k":
		p.cur = max(0, p.cur-1)
	case "down", "j":
		p.cur = min(len(p.options)-1, p.cur+1)
	case "enter":
		m.modal = nil
		return p.submit(p.options[p.cur])
	}
	return nil
}

func (p *pickerModal) view(*Model) string {
	lines := []string{titleSt.Render(p.title), ""}
	for i, o := range p.options {
		if i == p.cur {
			lines = append(lines, selFocus.Render("> "+o))
		} else {
			lines = append(lines, "  "+o)
		}
	}
	return strings.Join(append(lines, "", dim.Render("enter pick · esc cancel")), "\n")
}

// composeModal takes a message: ctrl+s sends, esc cancels.
type composeModal struct {
	title string
	area  textarea.Model
	send  func(string) tea.Cmd
}

// compose opens a message box; send gets the trimmed text.
func (m *Model) compose(title string, send func(string) tea.Cmd) tea.Cmd {
	ta := textarea.New()
	ta.ShowLineNumbers = false
	ta.CharLimit = 0
	ta.SetWidth(min(72, max(20, m.w-12)))
	ta.SetHeight(6)
	cmd := ta.Focus()
	m.modal = &composeModal{title: title, area: ta, send: send}
	return cmd
}

func (c *composeModal) update(m *Model, msg tea.Msg) tea.Cmd {
	if k, ok := msg.(tea.KeyMsg); ok {
		switch k.String() {
		case "esc":
			m.modal = nil
			m.setStatus("cancelled", false)
			return nil
		case "ctrl+s":
			body := strings.TrimSpace(c.area.Value())
			if body == "" {
				m.setStatus("empty message", true)
				return nil
			}
			m.modal = nil
			return c.send(body)
		}
	}
	var cmd tea.Cmd
	c.area, cmd = c.area.Update(msg)
	return cmd
}

func (c *composeModal) view(*Model) string {
	return titleSt.Width(c.area.Width()).Render(clean1(c.title)) + "\n\n" + c.area.View() + "\n\n" + dim.Render("ctrl+s send · esc cancel")
}
