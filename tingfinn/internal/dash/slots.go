package dash

// The slots and the work order, both from Pibbi's scripts/slots.ts, which owns
// every rule: tingfinn runs it and draws what it answers.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
)

// Slots runs slots.ts with args and returns what it printed; its error is one
// line, the script's own when it gave one.
func Slots(ctx context.Context, script string, args ...string) ([]byte, error) {
	if _, err := os.Stat(script); err != nil {
		return nil, fmt.Errorf("slots: %s not found", script)
	}
	var out, errs bytes.Buffer
	cmd := exec.CommandContext(ctx, "node", append([]string{"--experimental-strip-types", script}, args...)...)
	cmd.Stdout, cmd.Stderr = &out, &errs
	if err := cmd.Run(); err != nil {
		for _, l := range strings.Split(errs.String(), "\n") {
			if strings.HasPrefix(l, "slots: ") || strings.HasPrefix(l, "work-order: ") {
				return nil, errors.New(l)
			}
		}
		return nil, fmt.Errorf("slots: %w", err)
	}
	return out.Bytes(), nil
}

type slotUse struct{ Used, Total int }

// slotStatus is `slots.ts status --json`.
type slotStatus struct {
	Spec, Agent, Heavy slotUse
	UnfinishedSpecs    struct {
		Used  *int // nil while the command does not count them
		Limit int
	}
	Room *struct{ Cores, MemoryGb roomUse } // nil from an older command
	Jobs []heavyJob
}

type orderItem struct {
	Number   int
	Title    string
	Priority *string
	Next     *string // when it was marked next
	Started  bool    // a started item takes no next mark
	Approved bool    // David said yes to its start
	Tickets  int     // open tickets; more than none makes it a spec
	Reason   string  // why it stands there, or what it waits for
	Blocked  bool    // an issue blocks it; only a waiting item says, false without the field
}

// workOrder is what `slots.ts order --json --cached` prints.
type workOrder struct{ Order, Waiting []orderItem }

// place is where the order has an issue: n counts from 1 in line, 0 waiting;
// rank sorts the line before the waiting.
type place struct {
	n, rank int
	next    bool
	blocked bool // an issue blocks it
	started bool
	reason  string
}

// places is every issue of the order by number.
func (m *Model) places() map[int]place {
	out := map[int]place{}
	if o := m.ov.order; o != nil {
		live := m.liveIssues()
		for i, it := range slices.Concat(o.Order, o.Waiting) {
			p := place{rank: i, next: it.Next != nil, blocked: it.Blocked, started: it.Started, reason: clean1(it.Reason)}
			if i < len(o.Order) {
				full := m.noFreeSlot(it, live)
				if full == "" {
					p.n = i + 1
				}
				p.reason = full + p.reason
			}
			out[it.Number] = p
		}
	}
	return out
}

// liveIssues is the issues with a live session of their own, as the board ties
// them: the dispatcher starts one before GitHub has a branch that says started.
func (m *Model) liveIssues() map[int]bool {
	d, ps := m.ov.doc, m.prSet()
	bd := &boardData{d: d, ps: ps, by: map[int]*forge.Issue{}}
	for i := range m.ov.board {
		bd.by[m.ov.board[i].Number] = &m.ov.board[i]
	}
	if o := m.ov.order; o != nil {
		for _, it := range slices.Concat(o.Order, o.Waiting) {
			if bd.by[it.Number] == nil {
				bd.by[it.Number] = &forge.Issue{Number: it.Number, Open: true}
			}
		}
	}
	live := map[int]bool{}
	for _, l := range m.activity(d, ps) {
		// A tab with an agent that has not finished, or a session on another
		// machine with no tab to see.
		if t := l.r.tab; t != nil && len(t.Agents) > 0 && l.own != ownDone || t == nil && l.r.machine != "" && !l.done {
			if n := bd.lineIssue(l); n != 0 {
				live[n] = true
			}
		}
	}
	return live
}

// noFreeSlot says which full slots keep a ready item from starting: every new
// one needs an agent slot, a spec a spec slot too. One that is started, or has
// a live session, waits for none.
func (m *Model) noFreeSlot(it orderItem, live map[int]bool) string {
	s := m.ov.slots
	if s == nil || it.Started || live[it.Number] {
		return ""
	}
	var out string
	for _, k := range []struct {
		name   string
		needed bool
		slotUse
	}{{"spec", it.Tickets > 0, s.Spec}, {"agent", true, s.Agent}} {
		if k.needed && k.Used >= k.Total {
			out += fmt.Sprintf("no free %s slot (%d/%d) · ", k.name, k.Used, k.Total)
		}
	}
	return out
}

// readyToStart counts the order's approved, unstarted items without a live session that
// have the slots they need free; known is false while the slots or the order are not read.
func (m *Model) readyToStart() (n int, known bool) {
	s, o := m.ov.slots, m.ov.order
	if s == nil || o == nil {
		return 0, false
	}
	live, aside := m.liveIssues(), m.parkedWork()
	for _, it := range o.Order {
		if it.Approved && !it.Started && !aside[it.Number] && !live[it.Number] && m.noFreeSlot(it, live) == "" {
			n++
		}
	}
	return n, true
}

// withOrdered is board plus the order's issues it has no card for, so that
// each is listed where the others are. A sub-issue off the project comes
// without its Priority: it gets the order's.
func (m *Model) withOrdered(board []forge.Issue) []forge.Issue {
	o := m.ov.order
	if o == nil || m.ov.board == nil && m.ov.boardErr == "" {
		return board
	}
	out := slices.Clone(board)
	for _, it := range slices.Concat(o.Order, o.Waiting) {
		at := slices.IndexFunc(board, func(i forge.Issue) bool { return i.Number == it.Number })
		if at >= 0 && out[at].OffBoard && it.Priority != nil {
			out[at].Priority = *it.Priority
		}
		if at < 0 {
			i := forge.Issue{Number: it.Number, Title: it.Title, Open: true}
			if it.Priority != nil {
				i.Priority = *it.Priority
			}
			out = append(out, i)
		}
	}
	return out
}

// slotsJSON runs one of slots.ts's reading commands into v.
func slotsJSON(run func(context.Context, string, ...string) ([]byte, error), script string, v any, args ...string) error {
	cx, cancel := ctx()
	defer cancel()
	out, err := run(cx, script, args...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(out, v); err != nil {
		return fmt.Errorf("slots: %s answered no JSON: %w", args[0], err)
	}
	return nil
}

// slotsLoad refreshes the slots and the order when --slots names the script.
func (m *Model) slotsLoad() tea.Cmd {
	if m.SlotsScript == "" {
		return nil
	}
	var status tea.Cmd
	if !m.ov.busySlots {
		m.ov.busySlots = true
		run, script := m.slots, m.SlotsScript
		status = func() tea.Msg {
			s := &slotStatus{}
			err := slotsJSON(run, script, s, "status", "--json")
			return applyMsg(func(m *Model) tea.Cmd {
				m.ov.busySlots = false
				m.ov.slots, m.ov.slotsErr = s, ""
				if err != nil {
					m.ov.slots, m.ov.slotsErr = nil, oneLine(err.Error())
				}
				m.ovRebuild()
				return nil
			})
		}
	}
	return tea.Batch(status, m.orderLoad())
}

// orderLoad reads the order, from what `order` last stored while that is under
// 6 minutes old, else from GitHub; whether a held named lock is released is
// looked up on GitHub every time. A read asked for while one runs, as after n,
// follows it.
func (m *Model) orderLoad() tea.Cmd {
	if m.ov.busyOrder {
		m.ov.orderAgain = true
		return nil
	}
	m.ov.busyOrder = true
	run, script, repo := m.slots, m.SlotsScript, m.repo
	return func() tea.Msg {
		o := &workOrder{}
		err := slotsJSON(run, script, o, "order", "--json", "--cached", "--repo", repo)
		return applyMsg(func(m *Model) tea.Cmd {
			m.ov.busyOrder = false
			m.ov.orderErr = ""
			if err != nil {
				m.ov.orderErr = oneLine(err.Error()) // the last order stays
			} else {
				m.ov.order = o
			}
			m.ovRebuild()
			if m.ov.orderAgain {
				m.ov.orderAgain = false
				return m.orderLoad()
			}
			return nil
		})
	}
}

// markNext marks issue n as next, or takes the mark off (command unnext),
// with the command herr-nilsson runs.
func (m *Model) markNext(command string, n int) tea.Cmd {
	run, script, repo := m.slots, m.SlotsScript, m.repo
	done := fmt.Sprintf("#%d is next", n)
	if command == "unnext" {
		done = fmt.Sprintf("#%d is no longer next", n)
	}
	return m.act(confirmAct{busy: command + " #" + strconv.Itoa(n), done: done, run: func(cx context.Context) error {
		_, err := run(cx, script, command, strconv.Itoa(n), "--repo", repo)
		return err
	}})
}

// slotsCard shows the used and total slots, and the room and jobs of heavy
// jobs; nil without --slots.
func (m *Model) slotsCard() []string {
	if m.SlotsScript == "" {
		return nil
	}
	err := m.ov.slotsErr
	if err == "" {
		err = m.ov.orderErr
	}
	s := m.ov.slots
	head := ""
	switch {
	case err != "":
		head = errSt.Render("✘ error")
	case s == nil:
		head = dim.Render("checking…")
	}
	lines := []string{cardTitle("slots", head)}
	if err != "" {
		lines = append(lines, errSt.Render(err))
	}
	if s == nil {
		return lines
	}
	use := func(name string, used, total int, unit string) {
		st := okSt
		if used >= total {
			st = warnSt
		}
		lines = append(lines, meter(name, float64(used)/float64(max(1, total)), st, fmt.Sprintf("%d/%d%s", used, total, unit)))
	}
	use("specs", s.Spec.Used, s.Spec.Total, "")
	use("agents", s.Agent.Used, s.Agent.Total, "")
	cores, memory, room := s.room()
	if room {
		use("cores", cores.Used, *cores.Total, "")
		use("memory", memory.Used, *memory.Total, "G")
		lines = append(lines, smallPart(cores, memory))
	} else {
		use("heavy", s.Heavy.Used, s.Heavy.Total, "")
	}
	if u := s.UnfinishedSpecs; u.Used == nil {
		lines = append(lines, fmt.Sprintf("unfinished limit %d", u.Limit))
	} else {
		st := okSt
		if *u.Used >= u.Limit {
			st = warnSt
		}
		lines = append(lines, "unfinished "+st.Render(fmt.Sprintf("%d/%d", *u.Used, u.Limit)))
	}
	if room {
		lines = append(lines, jobLines(s.Jobs)...)
	}
	return lines
}

// slotsRows puts the slots in one line in the snapshot; the screen has the card.
func (m *Model) slotsRows(b *ovBuilder) {
	if m.SlotsScript == "" {
		return
	}
	m.tmpRow(b)
	if err := m.ov.slotsErr; err != "" {
		b.line("slots", err, errSt)
	}
	if err := m.ov.orderErr; err != "" {
		b.line("order-err", err, errSt)
	}
	s := m.ov.slots
	if s == nil {
		return
	}
	unfinished := fmt.Sprintf("limit %d", s.UnfinishedSpecs.Limit)
	if u := s.UnfinishedSpecs.Used; u != nil {
		unfinished = fmt.Sprintf("%d/%d", *u, s.UnfinishedSpecs.Limit)
	}
	heavy, jobs := fmt.Sprintf("heavy %d/%d", s.Heavy.Used, s.Heavy.Total), ""
	if cores, memory, room := s.room(); room {
		heavy = fmt.Sprintf("cores %d/%d · memory %d/%dG · %s", cores.Used, *cores.Total, memory.Used, *memory.Total, smallPart(cores, memory))
		jobs = jobSizes(s.Jobs)
	}
	b.line("slots", fmt.Sprintf("slots: specs %d/%d · agents %d/%d · %s%s · unfinished specs: %s",
		s.Spec.Used, s.Spec.Total, s.Agent.Used, s.Agent.Total, heavy, jobs, unfinished), dim)
}
