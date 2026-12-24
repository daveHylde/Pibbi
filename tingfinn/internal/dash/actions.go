package dash

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textarea"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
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
	// outcome, set instead of run, reports its own done text.
	outcome func(context.Context) (string, error)
	quit    bool
}

// mergeModeCurrent marks the current merge mode in the picker.
const mergeModeCurrent = " (current)"

var actions = []action{
	{key: "f", hint: "next", label: "Put the item first in the order (next)",
		when: func(r ovRow) bool { return r.placed && !r.next },
		run:  func(m *Model, r ovRow) tea.Cmd { return m.markNext("next", r.issue) }},
	{key: "f", hint: "unnext", label: "Take the next mark off",
		when: func(r ovRow) bool { return r.placed && r.next },
		run:  func(m *Model, r ovRow) tea.Cmd { return m.markNext("unnext", r.issue) }},
	{key: "e", hint: "enqueue", label: "Enqueue the PR: run the ready gate with your yes (--yes)",
		when: func(r ovRow) bool { return r.pr != 0 && !r.queued },
		run: func(m *Model, r ovRow) tea.Cmd {
			gate := m.ReadyGate
			m.ask(confirmAct{prompt: fmt.Sprintf("Queue #%d through the ready gate, with your yes?", r.pr),
				busy:    fmt.Sprintf("ready gate on #%d", r.pr),
				outcome: func(cx context.Context) (string, error) { return runGate(cx, gate, r.pr) }})
			return nil
		}},
	{key: "x", hint: "dequeue", label: "Dequeue the PR (auto-merge off), then tell its owner it is back",
		when: func(r ovRow) bool { return r.pr != 0 && r.queued },
		run: func(m *Model, r ovRow) tea.Cmd {
			agent, tell := m.ownerTeller(r.pr)
			m.ask(confirmAct{prompt: fmt.Sprintf("Pull #%d off the train (auto-merge off)?", r.pr),
				busy: "dequeuing", done: fmt.Sprintf("dequeued #%d; told %s", r.pr, agent),
				run: func(cx context.Context) error {
					if err := m.c.PRDisableAutoMerge(cx, r.pr); err != nil {
						return err
					}
					if err := tell(cx, fmt.Sprintf("user: pulled #%d off the train (auto-merge off); it is back with you", r.pr)); err != nil {
						return fmt.Errorf("dequeued #%d, but telling %s failed: %w", r.pr, agent, err)
					}
					return nil
				}})
			return nil
		}},
	{key: "a", hint: "answer", label: "Answer the waiting item (to the session that asked, and herr-nilsson)",
		when: func(r ovRow) bool { return r.wait != nil },
		run: func(m *Model, r ovRow) tea.Cmd {
			agent, tell := m.nilssonTeller()
			w := *r.wait
			asker, tellAsker := m.askerTeller(w)
			var box *composeModal
			cmd := m.compose("Answer: "+clean1(w.Text()), func(body string) tea.Cmd {
				head := fmt.Sprintf("user answers ▶ %s: %s", w.Tab, w.Text())
				send := m.act(confirmAct{busy: "sending answer",
					outcome: func(cx context.Context) (string, error) {
						if tellAsker == nil {
							return "answer sent to " + agent, tell(cx, head+"\n\n"+body)
						}
						missed := tellAsker(cx, head+"\n\n"+body)
						if missed == nil {
							if err := tell(cx, fmt.Sprintf("%s (also sent to %s)\n\n%s", head, asker, body)); err != nil {
								return fmt.Sprintf("answer sent to %s; %s did not get it (%s)", asker, agent, oneLine(err.Error())), nil
							}
							return "answer sent to " + asker + " and " + agent, nil
						}
						why := oneLine(missed.Error())
						if err := tell(cx, fmt.Sprintf("%s (%s did NOT get it: %s)\n\n%s", head, asker, why, body)); err != nil {
							return "", errors.Join(missed, err)
						}
						return fmt.Sprintf("%s did not get your answer (%s); sent to %s", asker, why, agent), nil
					}})
				return func() tea.Msg {
					msg := send().(actionMsg)
					if msg.err == nil {
						return msg
					}
					return applyMsg(func(m *Model) tea.Cmd {
						m.busy--
						m.setStatus(oneLine(msg.err.Error()), true)
						return m.reopen(box)
					})
				}
			})
			box = m.modal.(*composeModal)
			return cmd
		}},
	{key: "i", hint: "full text", label: "Show the waiting item or board line in full: nothing is cut there",
		when: func(r ovRow) bool { return r.wait != nil || r.full != nil },
		run: func(m *Model, r ovRow) tea.Cmd {
			lines := r.full
			if r.wait != nil {
				lines = m.waitDetail(r)
			}
			lines = append(slices.Clip(lines), r.marks...)
			m.modal = &waitModal{title: "Priority board", lines: lines}
			return nil
		}},
	{key: "M", hint: "message herr-nilsson", label: "Message herr-nilsson about the selected row, in a box for more lines", noRow: true,
		run: func(m *Model, _ ovRow) tea.Cmd { return m.messageAbout() }},
	{key: "t", hint: "merge mode", label: "Set the merge mode (writes the decisions file, tells herr-nilsson)", noRow: true,
		run: func(m *Model, _ ovRow) tea.Cmd {
			agent, tell := m.nilssonTeller()
			path, repo := m.ov.decisions, m.docRepo()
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
				m.ask(confirmAct{prompt: fmt.Sprintf("Set merge mode %s?", mode),
					busy: "setting merge mode", done: fmt.Sprintf("merge mode %s; told %s", mode, agent),
					run: func(cx context.Context) error {
						if err := nilsson.SetMergeMode(path, repo, mode, time.Now()); err != nil {
							return err
						}
						if err := tell(cx, fmt.Sprintf("user: merge mode %s (set in the decisions file)", mode)); err != nil {
							return fmt.Errorf("merge mode %s set, but telling %s failed: %w", mode, agent, err)
						}
						return nil
					}})
				return nil
			}
			m.modal = p
			return nil
		}},
}

// runGate runs the ready gate script with --yes on pr and returns its one
// outcome line: queued is success; any other outcome is an error naming it.
func runGate(cx context.Context, script string, pr int) (string, error) {
	if script == "" {
		return "", errors.New("no ready gate: start tingfinn with --train beside it")
	}
	var out, errb bytes.Buffer
	cmd := exec.CommandContext(cx, script, "--yes", strconv.Itoa(pr))
	cmd.Stdout, cmd.Stderr = &out, &errb
	err := cmd.Run()
	line, _, _ := strings.Cut(strings.TrimSpace(out.String()), "\n")
	switch {
	case err == nil:
		return line, nil
	case line != "":
		return "", errors.New(line)
	}
	return "", fmt.Errorf("ready gate on #%d: %v: %s", pr, err, strings.TrimSpace(errb.String()))
}

// reopen puts a box whose send failed back with its text, once no other box is open.
func (m *Model) reopen(box modal) tea.Cmd {
	if m.modal == nil {
		m.modal = box
		return nil
	}
	return tea.Tick(time.Second, func(time.Time) tea.Msg {
		return applyMsg(func(m *Model) tea.Cmd { return m.reopen(box) })
	})
}

// messageAbout opens a box for a message to herr-nilsson about the selected
// row, sent as the field sends it (sendBoard); a failed send leaves the box open.
func (m *Model) messageAbout() tea.Cmd {
	title := "Message " + m.nilssonAgent()
	r, _ := m.selected()
	t := target(r)
	if t.Ref != "" {
		title += " about " + t.Ref
	}
	var box *composeModal
	cmd := m.compose(title, func(body string) tea.Cmd {
		if err := m.sendBoard(t, body); err != nil {
			m.modal = box
			m.setStatus(oneLine(err.Error()), true)
		}
		return nil
	})
	box = m.modal.(*composeModal)
	return cmd
}

// rowRef names the row a message to herr-nilsson is about: what it is (a
// waiting item, PR, issue, kid or tab, with its machine) and the row as shown,
// a waiting item or board line in full.
// "" for a row that is none of these.
func rowRef(r ovRow) string {
	var what string
	switch {
	case r.wait != nil:
		what = "waiting item ▶ " + r.wait.Tab
	case strings.HasPrefix(r.key, "upcoming:"):
		what = "upcoming item"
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
	machine := r.machine // the session's; a line with an item is about the item
	if r.wait != nil {
		machine = r.wait.Machine
	}
	if machine != "" {
		what += " on " + machine
	}
	shown := strings.Join(r.lines, " ")
	if r.from > 0 {
		shown = ansi.TruncateLeft(ansi.Strip(shown), r.from, "")
	}
	switch {
	case r.wait != nil:
		shown = r.wait.Text() // the table cuts it
	case r.full != nil: // the board's cells leave names out
		var full []string
		for _, f := range r.full {
			full = append(full, f[1])
		}
		shown = joinNote(full...)
	}
	return clean1(what) + " (" + oneLine(clean1(shown)) + ")"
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
		"j/k ↑↓  move · g/G  top/bottom · ctrl+d/u  page · tab  to ▶1, then the next number",
		"n  to the next line that waits on you, down the screen and round",
		"enter/l  focus the row's tab in herdr; nothing on a row with no tab",
		"r  reload now · q  quit (stops the merge train this dashboard runs) · ctrl+c  quit without asking",
		"w  write to herr-nilsson in the field: enter sends (about the selected row), tab drops the row, esc leaves", "",
		errSt.Render("▶1") + " " + warnSt.Render("▶2") + " " + greySt.Render("▶3") + " ▶4  waits on you, in the order to do them: red holds up the release or",
		"  running work, yellow something, grey nothing, no colour urgency not set",
		"  Its whole line is light yellow, stronger when selected; there ▶ is dark red, brown, grey or black",
		"  (16 colours: red, magenta, blue, black)",
		dim.Render("▶") + "  listed for you, but nothing is open for you to act on yet",
		blockedMark + "  blocked by another issue, or waits for a merge or apply; where the place in the order stands",
		pendingMark + "  pending: a date, a gate, a hold, a lock, a free slot, a missing Priority or the limit",
		"   on unfinished specs",
		errSt.Render("!") + "  needs attention: an incident, a tab without an owner, a stopped rollout; i says what",
		warnSt.Render("↻") + "  the session runs old code and waits or restarts; " + errSt.Render("↻") + " the rollout stopped there",
		"◇  needs triage; herr-nilsson puts it to you",
		parkedGlyph.st.Render(parkedGlyph.mark) + "  parked: put aside on purpose; i says why", ""}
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
