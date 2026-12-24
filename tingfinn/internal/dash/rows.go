package dash

import (
	"cmp"
	"context"
	"fmt"
	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"maps"
	"slices"
	"sort"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
	"github.com/daveHylde/Pibbi/tingfinn/internal/train"
)

// The board: one repo at a glance. Its two curated files give what only their
// writers know: herr-nilsson's decisions file (--decisions: goal, merge mode,
// waiting on you, plan, adopted sessions) and the dispatcher's sessions file
// (--sessions: sessions, PR owners). Everything else is read live: herdr tabs, open PRs, the merge train's
// status.json, needs-triage issues and the GitHub Actions runs.

// Refresh cadence: files are checked every tick and redraw on change; herdr
// on this machine every ovLocalEvery ticks, on other machines every
// ovRemoteEvery (no longer than tabGrace: the watch judges their tabs), GitHub
// every ovSlowEvery: every session shares its hourly GraphQL quota (#688).
const (
	ovTick        = time.Second
	ovLocalEvery  = 5
	ovRemoteEvery = 120
	ovSlowEvery   = 300
)

type ovState struct {
	decisions  string // herr-nilsson's decisions file; "" = none
	role       string // Pibbi's sticky role; "designer" filters the screen's Priority board
	sessions   string // the dispatcher's sessions file; "" = none
	doc        *nilsson.Doc
	docErr     string
	docStamp   string
	docGen     int // counts the board files' reads, so a load knows whether they changed under it
	trainPath  string
	train      *nilsson.Train
	trainErr   string
	trainStamp string
	rollout    rollout
	down       train.Down     // why this board's own train does not run
	holds      []nilsson.Hold // herr-nilsson's standing orders' hold lines
	holdsErr   string
	holdsStamp string

	landed        map[int]bool      // issues waited on for a merge, as last looked up: closed, or its PR merged
	applied       []nilsson.Applied // the applied records
	appliedUnread bool              // they could not be read
	appliedStamp  string

	slots      *slotStatus // nil until read, or when reading failed
	order      *workOrder  // the last order read
	slotsErr   string
	orderErr   string
	busySlots  bool
	busyOrder  bool
	orderAgain bool // a read was asked for while one ran

	tabs       map[string][]nilsson.Tab // by machine label, "" = this machine
	others     map[string][]nilsson.Tab // by machine label: tabs in other workspaces, read when a waiting row's tab is not in tabs
	othersOld  map[string]bool          // others read before the decisions file last changed: a tab not in them may still be live
	herdrErr   map[string]string        // by machine label; "machines" = the machine list
	prs        []gh.OpenPR
	prsErr     string
	prsRead    bool        // the open PRs were read once
	prsStale   bool        // the last read of them brought no list: prs is an earlier one's
	merged     []time.Time // when the last merged PRs merged
	runs       []gh.Run    // the newest workflow runs; nil until read
	runsErr    string
	board      []forge.Issue // the priority board; nil until read
	boardErr   string
	triage     []gh.TriageIssue
	slowAt     time.Time // last GitHub load started
	remoteRead bool      // the machine list was read once

	ticks                         int
	busyLocal, busyRemote, busyGH bool
	top                           int // first visible line
}

// ovRow is one entry of the Overview: pre-rendered lines and what acting on
// it targets. Rows without sel are headers and notes.
type ovRow struct {
	lines   []string
	notes   []string // board messages about it, under it
	sel     bool
	key     string
	tab     *nilsson.Tab     // place to act: enter focuses it
	agent   string           // kid to message
	machine string           // the kid's machine
	pr      int              // PR row
	queued  bool             // the PR is queued: auto-merge on or in the train's queue
	issue   int              // issue row
	wait    *nilsson.Waiting // what waits on the user on this row
	head    bool             // a section header
	from    int              // the row starts at this column; left of it is another card's line
	alt     string           // the key of the issue's line when an item gave this row its own
	under   []ovRow          // what a spec's line has of its tickets, to find it by
	rank    int              // a board line's number among what waits on the user; 0 = none
	placed  bool             // a board line the order has, not started
	next    bool             // and marked next
	mark    glyph            // ▶ and its number, first on its line; numbered, readyLine colours it; dimmed, it keeps its colour when selected
	full    [][2]string      // a board line's full text, for i
	bad     string           // the red ! after mark, in the first column
	marks   [][2]string      // what its ! and ↻ stand for, for i
}

// hasBoard reports whether tingfinn was given a board file to read.
func (m *Model) hasBoard() bool { return m.ov.decisions != "" || m.ov.sessions != "" }

// ovFiles re-reads the board files and the train's status.json when their
// stamps changed (or always with force) and reports whether any did. A board
// file that does not exist reads as empty.
func (m *Model) ovFiles(force bool) bool {
	changed := false
	if m.hasBoard() {
		m.ov.rollout = loadRollout() // shown at the next rebuild, at most a tick away
		if s := nilsson.Stamp(m.ov.decisions) + "|" + nilsson.Stamp(m.ov.sessions); force || s != m.ov.docStamp {
			m.ov.docStamp, changed = s, true
			m.ov.docGen++
			m.ov.doc, m.ov.docErr = nil, ""
			m.ov.othersOld = map[string]bool{} // a new item's tab may be newer than the tabs read
			for mc := range m.ov.others {
				m.ov.othersOld[mc] = true
			}
			d, err := nilsson.LoadBoard(m.ov.decisions, m.ov.sessions)
			if err != nil {
				m.ov.docErr = oneLine(err.Error())
			} else {
				m.ov.doc = &d
			}
		}
	}
	if p := nilsson.OrdersPath(m.ov.decisions); force || nilsson.Stamp(p) != m.ov.holdsStamp {
		m.ov.holdsStamp, changed = nilsson.Stamp(p), true
		holds, err := nilsson.LoadHolds(p)
		m.ov.holds, m.ov.holdsErr = holds, ""
		if err != nil {
			m.ov.holdsErr = oneLine(err.Error())
		}
	}
	if p := m.appliedPath(); force || changed || nilsson.Stamp(p) != m.ov.appliedStamp {
		m.ov.appliedStamp, changed = nilsson.Stamp(p), true
		records, err := nilsson.LoadApplied(p)
		m.ov.applied, m.ov.appliedUnread = records, err != nil
		if err != nil {
			m.setStatus("applied records: "+oneLine(err.Error()), true)
		}
		m.clearWaits()
	}
	if s := nilsson.Stamp(m.ov.trainPath); force || s != m.ov.trainStamp || m.ov.train != nil && m.ov.train.Running {
		// A running train is re-read every tick: its process may have died.
		was := m.ov.train
		m.ov.trainStamp = s
		t, ok, err := nilsson.LoadTrain(m.ov.trainPath)
		m.ov.train, m.ov.trainErr = nil, ""
		switch {
		case err != nil:
			m.ov.trainErr = oneLine(err.Error())
		case ok:
			m.ov.train = &t
		}
		changed = changed || force || was == nil || m.ov.train == nil || was.UpdatedAt != t.UpdatedAt || was.Running != t.Running
	}
	changed = m.msgFiles(force) || changed
	if r := nilsson.StickyRole(); r != m.ov.role {
		m.ov.role, changed = r, true
	}
	return changed
}

// ovLoad starts the live loads: herdr on this machine (local), and herdr on
// other machines plus GitHub (slow).
func (m *Model) ovLoad(local, slow bool) tea.Cmd { return m.ovLoadEach(local, slow, slow) }

// ovLoadEach is ovLoad with other machines (remote) and GitHub (slow) apart. A
// load still running is not doubled.
func (m *Model) ovLoadEach(local, remote, slow bool) tea.Cmd {
	var cmds []tea.Cmd
	h, repo, c, fb, gen := m.herdr, m.repo, m.c, m.Forge, m.ov.docGen
	var waiting []nilsson.Waiting
	if m.ov.doc != nil {
		waiting = m.ov.doc.Waiting
	}
	if local && !m.ov.busyLocal {
		m.ov.busyLocal = true
		cmds = append(cmds, func() tea.Msg {
			cx, cancel := ctx()
			defer cancel()
			tabs, err := h.Tabs(cx, "", repo)
			others, ok := otherTabs(cx, h, "", tabs, err, waiting)
			readPrompts(cx, h, "", tabs, others, waiting)
			return applyMsg(func(m *Model) tea.Cmd {
				m.ov.busyLocal = false
				m.ovSetOthers("", others, ok, gen)
				m.ovSetTabs("", tabs, err)
				return nil
			})
		})
	}
	if slow {
		m.ov.slowAt = time.Now()
	}
	if remote && !m.ov.busyRemote {
		m.ov.busyRemote = true
		cmds = append(cmds, func() tea.Msg {
			cx, cancel := ctx()
			defer cancel()
			ms, err := h.Machines(cx)
			got := map[string][]nilsson.Tab{}
			errs := map[string]error{}
			others := map[string][]nilsson.Tab{}
			for _, mc := range ms {
				got[mc], errs[mc] = h.Tabs(cx, mc, repo)
				if o, ok := otherTabs(cx, h, mc, got[mc], errs[mc], waiting); ok {
					others[mc] = o
				}
				readPrompts(cx, h, mc, got[mc], others[mc], waiting)
			}
			return applyMsg(func(m *Model) tea.Cmd {
				m.ov.busyRemote = false
				for mc := range m.ov.tabs {
					if _, ok := got[mc]; !ok && mc != "" {
						delete(m.ov.tabs, mc)
						delete(m.ov.others, mc)
					}
				}
				for mc := range m.ov.herdrErr {
					if _, ok := got[mc]; !ok && mc != "" && mc != "machines" {
						delete(m.ov.herdrErr, mc)
					}
				}
				m.ovSetErr("machines", err)
				m.ov.remoteRead = m.ov.remoteRead || err == nil
				for mc, tabs := range got {
					o, ok := others[mc]
					m.ovSetOthers(mc, o, ok, gen)
					m.ovSetTabs(mc, tabs, errs[mc])
				}
				m.ovRebuild()
				return nil
			})
		})
	}
	if slow {
		cmds = append(cmds, m.slotsLoad())
	}
	if slow && !m.ov.busyGH {
		m.ov.busyGH = true
		waits := m.mergeWaits()
		cmds = append(cmds, func() tea.Msg {
			cx, cancel := ctx()
			defer cancel()
			prs, merged, err := c.OpenPRs(cx)
			tri, terr := c.TriageIssues(cx)
			runs, rerr := c.WorkflowRuns(cx)
			var board []forge.Issue
			var berr error
			if fb != nil {
				board, berr = fb.PriorityBoard(cx)
			}
			landed, lerr := map[int]bool{}, error(nil)
			for _, n := range waits {
				if done, err := c.Landed(cx, n); err != nil {
					lerr = fmt.Errorf("wait on #%d: %w", n, err)
				} else {
					landed[n] = done
				}
			}
			return applyMsg(func(m *Model) tea.Cmd {
				m.ov.busyGH = false
				if m.ov.landed == nil {
					m.ov.landed = map[int]bool{}
				}
				maps.Copy(m.ov.landed, landed) // one that could not be read stays as it was
				m.clearWaits()
				if lerr != nil {
					m.setStatus(oneLine(lerr.Error()), true)
				}
				m.ov.boardErr = ""
				if berr != nil {
					m.ov.boardErr = oneLine(berr.Error())
				} else if fb != nil {
					m.ov.board = board
				}
				m.ov.prsErr, m.ov.prsStale = "", prs == nil
				if err != nil {
					m.ov.prsErr = oneLine(err.Error())
				}
				if prs != nil { // a list comes with an error when only some labels failed
					m.ov.prs, m.ov.prsRead, m.ov.merged = prs, true, merged
				}
				if terr == nil {
					m.ov.triage = tri
				}
				m.ov.runsErr = ""
				if rerr != nil {
					m.ov.runsErr = oneLine(rerr.Error())
				} else {
					m.ov.runs = runs
				}
				m.ovRebuild()
				return nil
			})
		})
	}
	return tea.Batch(cmds...)
}

func (m *Model) ovSetTabs(machine string, tabs []nilsson.Tab, err error) {
	if m.ov.tabs == nil {
		m.ov.tabs = map[string][]nilsson.Tab{}
	}
	m.ovSetErr(machine, err)
	if err == nil {
		keepAsks(tabs, m.ov.tabs[machine])
		m.ov.tabs[machine] = tabs
	}
	m.ovRebuild()
}

// keepAsks carries an earlier Asks over to each tab whose panes could not be
// read now: one herdr error must not drop an open prompt's row.
func keepAsks(tabs, was []nilsson.Tab) {
	for i := range tabs {
		if tabs[i].Asks != nilsson.PromptUnknown {
			continue
		}
		for _, w := range was {
			if w.ID == tabs[i].ID {
				tabs[i].Asks = w.Asks
			}
		}
	}
}

// otherTabs is machine's tabs outside the repo's workspace, read only when a
// waiting row names a tab that is not in tabs; ok false when not read.
func otherTabs(cx context.Context, h nilsson.Herdr, machine string, tabs []nilsson.Tab, err error, waiting []nilsson.Waiting) ([]nilsson.Tab, bool) {
	if err != nil {
		return nil, false
	}
	for _, w := range waiting {
		if w.Machine == machine && w.Tab != "" && nilsson.FindTab(tabs, w.Tab) == nil {
			o, err := h.OtherTabs(cx, machine, tabs)
			return o, err == nil
		}
	}
	return nil, false
}

// readPrompts reads whether something is open for the user in machine's tabs
// that waiting names and in the repo's wizard tabs, and whether a prompt is
// open beside the session of each other tab of the repo's.
func readPrompts(cx context.Context, h nilsson.Herdr, machine string, tabs, others []nilsson.Tab, waiting []nilsson.Waiting) {
	want := map[string]bool{}
	for _, t := range tabs {
		want[t.ID] = isWizardTab(t.Label)
	}
	for _, w := range waiting {
		if w.Machine != machine || w.Tab == "" {
			continue
		}
		if t := nilsson.FindTab(tabs, w.Tab); t != nil {
			want[t.ID] = true
		} else if t := nilsson.FindTab(others, w.Tab); t != nil {
			want[t.ID] = true
		}
	}
	h.ReadPrompts(cx, machine, tabs, others, want)
}

// ovSetOthers stores machine's tabs outside the repo's workspace, read by a load
// that started at board files' read gen: old already when they were read again since.
func (m *Model) ovSetOthers(machine string, tabs []nilsson.Tab, ok bool, gen int) {
	if !ok {
		delete(m.ov.others, machine)
		return
	}
	if m.ov.others == nil {
		m.ov.others = map[string][]nilsson.Tab{}
	}
	m.ov.others[machine] = tabs
	if gen != m.ov.docGen {
		m.ov.othersOld[machine] = true // ovFiles made the map
		return
	}
	delete(m.ov.othersOld, machine)
}

// ovSetErr records herdr's error for key (a machine label), or clears it.
func (m *Model) ovSetErr(key string, err error) {
	if err == nil {
		delete(m.ov.herdrErr, key)
		return
	}
	if m.ov.herdrErr == nil {
		m.ov.herdrErr = map[string]string{}
	}
	m.ov.herdrErr[key] = oneLine(err.Error())
}

// finished reports whether session k is over: its work done or its agent gone.
func finished(k nilsson.Kid) bool { return k.State == "done" || k.State == "gone" }

// prSession names the session (or herr-nilsson) that owns open PR p on the
// board files, finished or not (prHolder). "" when none does.
func (m *Model) prSession(p gh.OpenPR, ps *prSet) string {
	who, _ := m.prHolder(p, ps)
	return who
}

// prHolder is the session that owns p and its machine: the sessions file's kid
// listing it, its owners entry, an adopted session listing it, the session of
// its branch, of the issue it closes or its branch names, or, for a session
// with no PR yet, of the issue its title names; else herr-nilsson by name in
// owners. An owners entry's machine is this one when a kid of that name is
// here, finished or not (the dispatcher writes owners for its own sessions),
// else its kid's.
func (m *Model) prHolder(p gh.OpenPR, ps *prSet) (who, machine string) {
	d := m.ov.doc
	if d == nil {
		return "", ""
	}
	kid := func(match func(nilsson.Kid) bool) (over nilsson.Kid) { // an unfinished one first
		for _, k := range d.Kids {
			if k.Name == "" || !match(k) {
				continue
			}
			if !finished(k) {
				return k
			}
			if over.Name == "" {
				over = k
			}
		}
		return over
	}
	o := nilsson.Kid{Name: d.Owners[p.Number]}
	named := func(k nilsson.Kid) bool { return strings.EqualFold(k.Name, o.Name) }
	if !slices.ContainsFunc(d.Kids, func(k nilsson.Kid) bool { return named(k) && k.Machine == "" }) {
		o.Machine = kid(named).Machine
	}
	for _, k := range []nilsson.Kid{
		kid(func(k nilsson.Kid) bool { return !k.Adopted && k.PR == p.Number }),
		o,
		kid(func(k nilsson.Kid) bool { return k.Adopted && k.PR == p.Number }),
		// Also a session with another PR on its entry: it may have more, stacked drafts say.
		kid(func(k nilsson.Kid) bool { return k.Branch != "" && k.Branch == p.HeadRefName }),
		kid(func(k nilsson.Kid) bool { return worksOn(p, k.Issue) }),
		kid(func(k nilsson.Kid) bool {
			return k.PR == 0 && ps.forBranch(k.Branch) == 0 && ps.forIssue(k.Issue) == p.Number &&
				!slices.ContainsFunc(ps.prs, func(q gh.OpenPR) bool { return worksOn(q, k.Issue) })
		}),
	} {
		if k.Name != "" && k.Name != "herr-nilsson" {
			return k.Name, k.Machine
		}
	}
	return o.Name, o.Machine
}

// holdings is each session's open PRs by prHolder.
type holdings struct {
	of    map[string][]int // by holderKey, in the order of the PR list
	taken map[int]bool     // the PRs prHolder names anybody for
}

// holderKey is a session by machine and name: a name may be used on two machines.
func holderKey(machine, name string) string { return machine + "/" + strings.ToLower(name) }

// holdings works ps's holdings out once.
func (m *Model) holdings(ps *prSet) *holdings {
	if ps.held == nil {
		h := &holdings{of: map[string][]int{}, taken: map[int]bool{}}
		for _, p := range ps.prs {
			if who, mc := m.prHolder(p, ps); who != "" {
				h.of[holderKey(mc, who)] = append(h.of[holderKey(mc, who)], p.Number)
				h.taken[p.Number] = true
			}
		}
		ps.held = h
	}
	return ps.held
}

// heldPRs is the open PRs of the session name on machine.
func (m *Model) heldPRs(ps *prSet, machine, name string) []gh.OpenPR {
	var out []gh.OpenPR
	for _, n := range m.holdings(ps).of[holderKey(machine, name)] {
		if p, ok := ps.open(n); ok {
			out = append(out, p)
		}
	}
	return out
}

// sessionPRs is s's open PRs: those it holds, and the one it works on
// (sessionPR) when prHolder names nobody for that.
func (m *Model) sessionPRs(ps *prSet, s sessions.Session) []gh.OpenPR {
	out := m.heldPRs(ps, s.Machine, s.Name)
	if p, ok := ps.open(sessionPR(ps, s)); ok && !m.holdings(ps).taken[p.Number] {
		out = append(out, p)
	}
	return out
}

// prOwner names who has open PR p: its session, else a waiting item about it,
// the user's verification, or the merge train when it is queued. "" when
// nobody does: the PR needs an owner.
func (m *Model) prOwner(p gh.OpenPR, ps *prSet) string {
	d := m.ov.doc
	if d == nil {
		return ""
	}
	if who := m.prSession(p, ps); who != "" {
		return who
	}
	for _, w := range d.Waiting {
		if w.PR == p.Number {
			return "waiting on you"
		}
	}
	switch {
	case p.HasLabel(gh.NeedsHuman) || p.VerifyIssue != "":
		return "verification"
	case ps.queued[p.Number]:
		return "merge train"
	}
	return ""
}

// onTrain reports whether PR p is in the merge train's queue. A stopped train's
// queue is as it was left: a PR whose auto-merge went off since is not in it.
func (m *Model) onTrain(p gh.OpenPR) bool {
	t := m.ov.train
	if t == nil || !t.Running && !p.AutoMerge {
		return false
	}
	for _, c := range t.Queue {
		if c.PR == p.Number {
			return true
		}
	}
	return false
}

type ovBuilder struct {
	rows     []ovRow
	w        int
	notReady func(nilsson.Waiting) string // Model.notReady; nil = every waiting row is ready
}

func (b *ovBuilder) head(s string) { b.headSt(s, titleSt) }

// headSt is a section header in st.
func (b *ovBuilder) headSt(s string, st lipgloss.Style) {
	if len(b.rows) > 0 {
		b.rows = append(b.rows, ovRow{lines: []string{""}, key: "gap:" + s})
	}
	b.rows = append(b.rows, ovRow{lines: []string{st.Render(s)}, key: "head:" + s, head: true})
}

// item adds a selectable entry: text wrapped, then each note wrapped and
// indented below it.
func (b *ovBuilder) item(r ovRow, text string, notes ...string) {
	b.iconItem(r, glyph{}, text, notes...)
}

// glyph is a one-column state mark in its colour; the zero glyph is a blank.
type glyph struct {
	mark string
	st   lipgloss.Style
}

// iconItem is item with g in front of its first line.
func (b *ovBuilder) iconItem(r ovRow, g glyph, text string, notes ...string) {
	r.sel = true
	r.lines = wrapLines(text, b.w, "  ", "  ", plain)
	if g.mark != "" {
		r.lines[0] = g.st.Render(g.mark) + " " + strings.TrimPrefix(r.lines[0], "  ")
	}
	for _, n := range notes {
		if n != "" {
			r.lines = append(r.lines, wrapLines(n, b.w, "    ", "    ", dim)...)
		}
	}
	b.rows = append(b.rows, r)
}

// oneLine is a selectable entry kept to one line: g, then text cut to fit.
func (b *ovBuilder) oneLine(r ovRow, g glyph, text string) {
	r.sel = true
	r.lines = []string{g.st.Render(g.mark) + " " + ansi.Truncate(clean1(text), max(4, b.w-2), "…")}
	b.rows = append(b.rows, r)
}

func (b *ovBuilder) line(key, text string, st lipgloss.Style) {
	b.rows = append(b.rows, ovRow{lines: wrapLines(text, b.w, "", "  ", st), key: key})
}

// wrapLines wraps untrusted text s to w columns with first/rest indents.
func wrapLines(s string, w int, first, rest string, st lipgloss.Style) []string {
	s = clean1(s)
	ww := max(4, w-ansi.StringWidth(rest))
	parts := strings.Split(ansi.Wrap(s, ww, ""), "\n")
	out := make([]string, len(parts))
	for i, p := range parts {
		ind := rest
		if i == 0 {
			ind = first
		}
		out[i] = ind + st.Render(p)
	}
	return out
}

// ovRows builds the board at width w: for the screen, or with snap for the
// snapshot's Markdown, which keeps the slots and merge mode lines, each
// kid's state, PR and next step, and the merge train section that the screen
// shows as its dashboard.
func (m *Model) ovRows(w int, snap bool) []ovRow {
	b := &ovBuilder{w: w}
	d := m.ov.doc
	kidIssue := map[int]bool{}
	if d != nil {
		for _, k := range d.Kids {
			if k.Issue != 0 {
				kidIssue[k.Issue] = true
			}
		}
	}

	if d != nil {
		for i := range d.Waiting {
			if t, _ := m.waitTab(d.Waiting[i]); t != nil {
				d.Waiting[i].Label, d.Waiting[i].TabID = t.Label, t.ID
			}
		}
	}
	ps := m.prSet()
	act := m.activity(d, ps)

	// 0. Slots; on the screen, the dashboard
	if snap {
		m.slotsRows(b)
	} else {
		m.dashRows(b, ps, act)
	}

	// 1. Merge mode; on the screen, on the dashboard
	switch {
	case !snap: // a board file's error is under the Priority board's heading
	case m.ov.docErr != "":
		b.line("doc-err", m.ov.docErr, errSt)
	case d == nil:
	default:
		if d.Goal != "" {
			b.line("goal", "goal: "+d.Goal, dim)
		}
		mode := "merge mode: " + orDash(d.MergeMode.Mode)
		if d.MergeMode.SetAt != "" {
			mode += " (set " + d.MergeMode.SetAt + ")"
		}
		b.line("mode", mode, dim)
	}

	// 2. Waiting on you: the decisions file's items, top first, then what herdr shows
	// live that it has not listed yet (blocked agents, open wizard tabs). The
	// screen has them on the priority board.
	if snap {
		m.waitingRows(b, d, ps)
	}

	// Incidents (problems herr-nilsson has not solved) and the rollout (a
	// stopped one, and the sessions still on old code): sections of the snapshot
	// only, marks on the screen's Priority board.
	if snap {
		m.incidentRows(b)
		m.rolloutRows(b)
	}

	// 3. The priority board: each open issue with its session and PR (what it
	// waits on is in i and the snapshot); on the screen, with what waits on the
	// user marked and No issue first. The snapshot adds Off board and Current
	// activity and Upcoming (the PRs no tab has) for herr-nilsson.
	m.boardRows(b, d, ps, append([]actLine(nil), act...), snap)
	if snap {
		up := &ovBuilder{w: w, notReady: m.notReady}
		if d != nil && (len(d.Upcoming) > 0) {
			up.upcomingRows(d, ps)
		}
		m.activityRows(b, act)
		if len(up.rows) > 0 {
			b.rows = append(b.rows, ovRow{lines: []string{""}, key: "gap:Upcoming"})
			b.rows = append(b.rows, up.rows...)
		}
	}

	if snap {
		b.parkedRows(d)
	}

	// The snapshot keeps every open PR with its owner.
	if snap {
		b.head("Open PRs")
		switch {
		case m.ov.prsErr != "":
			b.line("prs-err", m.ov.prsErr, errSt)
		case m.ov.prs == nil:
			b.line("prs-wait", "loading…", dim)
		case len(m.ov.prs) == 0:
			b.line("prs-none", "no open PRs", dim)
		}
		for _, p := range m.ov.prs {
			queued := ps.queued[p.Number]
			g, states := prGlyph(p, queued), prStates(p, queued)
			switch owner := m.prOwner(p, ps); {
			case d == nil:
			case owner == "":
				g, states = glyph{"!", errSt}, append([]string{"needs an owner"}, states...)
			default:
				states = append(states, "owner "+owner)
			}
			b.oneLine(ovRow{key: fmt.Sprintf("pr:%d", p.Number), pr: p.Number, queued: queued}, g,
				fmt.Sprintf("#%d %s (%s) · %s", p.Number, p.Title, p.Author, strings.Join(states, ", ")))
		}
	}

	// 6. Merge train; on the screen, the dashboard
	if snap {
		m.trainRows(b)
	}

	// 7. Needs triage: the snapshot's; on the screen, ◇ on the priority board
	if !snap {
		return b.rows
	}
	var tri []gh.TriageIssue
	for _, x := range m.ov.triage {
		if !kidIssue[x.Number] {
			tri = append(tri, x)
		}
	}
	if len(tri) > 0 {
		b.head("Needs triage · herr-nilsson puts these to you")
		for _, x := range tri {
			b.item(ovRow{key: fmt.Sprintf("issue:%d", x.Number), issue: x.Number}, fmt.Sprintf("#%d %s", x.Number, x.Title))
		}
	}
	return b.rows
}

type liveWait struct {
	tab  *nilsson.Tab
	wait nilsson.Waiting
}

// paneAsks is what the board and its mail say of a prompt beside a session:
// never the screen's own text, which may be secret.
const paneAsks = "a password, PIN or Enter prompt is open in a pane beside the session"

// liveWaiting is what herdr shows waiting on the user that listed does not
// name by tab: tabs whose agent is blocked, wizard tabs, but for one read to
// have nothing open, and tabs with a prompt beside their session, but the
// user's own.
func (m *Model) liveWaiting(listed []nilsson.Waiting) []liveWait {
	named := m.waitingTabs(listed)
	machines := make([]string, 0, len(m.ov.tabs))
	for mc := range m.ov.tabs {
		machines = append(machines, mc)
	}
	sort.Strings(machines)
	var out []liveWait
	for _, mc := range machines {
		for _, t := range m.ov.tabs[mc] {
			if named[mc+"\x00"+t.ID] {
				continue
			}
			var what string
			switch {
			case isWizardTab(t.Label) && t.Prompt != nilsson.PromptNone:
				what = "run the wizard"
			case t.Status == "blocked":
				what = "blocked, waits on you"
				if len(t.Agents) > 0 {
					what = t.Agents[0] + " is " + what
				}
			case t.Asks == nilsson.PromptOpen && !(m.ov.doc != nil && m.ov.doc.IsYours(t)):
				what = paneAsks
			default:
				continue
			}
			t := t
			out = append(out, liveWait{tab: &t, wait: nilsson.Waiting{Machine: mc, Tab: t.Label, What: what}})
		}
	}
	return out
}

// isWizardTab reports whether label is a tab opened for the user's own steps
// ("wizard: <slug>" or "you: <task>").
func isWizardTab(label string) bool {
	l := strings.ToLower(label)
	return strings.HasPrefix(l, "wizard:") || strings.HasPrefix(l, "you:")
}

// TrainDown is the supervisor's word on why this board's train does not run;
// the zero Down takes it back.
func TrainDown(d train.Down) tea.Msg {
	return applyMsg(func(m *Model) tea.Cmd {
		m.ov.down = d
		m.ovRebuild()
		return nil
	})
}

// downWhy is since when and why no train runs, and when the supervisor tries
// again; both empty while one runs or nothing says. The supervisor's word
// holds until a status.json written later shows another train ran since. After
// tries that ran nothing, the file still says why the last train ended.
func (m *Model) downWhy() (why, next string) {
	t, d := m.ov.train, m.ov.down
	if t != nil && t.Running {
		return "", ""
	}
	var at time.Time // when a train last ran, as status.json has it
	ended := ""      // why it ended; "" when nothing but a stop shows
	if t != nil && !t.UpdatedAt.IsZero() {
		at = t.UpdatedAt
		boot := nilsson.BootTime()
		switch {
		// Within a minute: the script's clocks drop fractions of a second.
		case !t.StopsAt.IsZero() && at.After(t.StopsAt.Add(-time.Minute)):
			ended = "its hours ran out"
		// A clean shutdown lets the train write that it stopped, just before.
		case at.Before(boot) && (t.Left || boot.Sub(at) < 5*time.Minute):
			ended = "the machine restarted"
		case t.Left:
			ended = "it died"
		}
	}
	if d.Why != "" && !at.After(d.Since) {
		since, why := d.Since, d.Why
		if d.NoRun && !at.IsZero() {
			since = at
			if ended != "" {
				why = ended + "; " + why
			}
		}
		return "down since " + m.clock(since) + ": " + why, "next try " + m.clock(d.Next)
	}
	if at.IsZero() {
		return "", ""
	}
	return "down since " + m.clock(at) + ": " + cmp.Or(ended, "it was stopped"), ""
}

// clock is t's local time of day, with the date when it is not today's.
func (m *Model) clock(t time.Time) string {
	t, now := t.Local(), m.now().Local()
	if t.YearDay() != now.YearDay() || t.Year() != now.Year() {
		return t.Format("2 Jan 15:04")
	}
	return t.Format("15:04")
}

func (m *Model) trainRows(b *ovBuilder) {
	t := m.ov.train
	b.head("Merge train")
	defer m.offTrainRows(b)
	switch {
	case m.ov.trainErr != "":
		b.line("train-err", m.ov.trainErr, errSt)
		return
	}
	why, next := m.downWhy()
	if next != "" {
		why += " · " + next
	}
	if t == nil {
		if why != "" {
			b.line("train-state", "stopped · "+why, warnSt)
		} else {
			b.line("train-none", "no merge train has run for this repo", dim)
		}
		return
	}
	state := "stopped"
	if why != "" {
		state += " · " + why
	}
	st := warnSt
	if t.Running {
		state, st = "running", okSt
		if !t.StartedAt.IsZero() {
			state += " since " + t.StartedAt.Local().Format("15:04")
		}
		if !t.StopsAt.IsZero() {
			state += " · stops " + t.StopsAt.Local().Format("15:04")
		}
	}
	if !t.UpdatedAt.IsZero() {
		state += " · updated " + relTime(t.UpdatedAt)
	}
	b.line("train-state", state, st)
	if len(t.Queue) == 0 {
		b.line("train-empty", "nothing queued", dim)
	}
	for i, c := range t.Queue {
		b.item(ovRow{key: fmt.Sprintf("car:%d", c.PR), pr: c.PR, queued: true},
			fmt.Sprintf("%d. #%d %s", i+1, c.PR, c.Title), carState(c))
	}
	if t.Next != 0 {
		b.line("train-next", fmt.Sprintf("next to land: #%d", t.Next), plain)
	}
	if e := t.LastMerged; e != nil {
		b.line("train-merged", fmt.Sprintf("last merged: #%d · %s", e.PR, relTime(e.At)), dim)
	}
	if e := t.LastPulled; e != nil {
		s := fmt.Sprintf("last pulled: #%d · %s", e.PR, relTime(e.At))
		if e.Reason != "" {
			s += ": " + e.Reason
		}
		b.line("train-pulled", s, dim)
	}
}

// offTrainRows lists open PRs with auto-merge on that the train's queue lacks.
func (m *Model) offTrainRows(b *ovBuilder) {
	why := "queued, train not running"
	if m.ov.train != nil && m.ov.train.Running {
		why = "queued, not in the train's queue"
	}
	for _, p := range m.ov.prs {
		if p.AutoMerge && !m.onTrain(p) {
			b.item(ovRow{key: fmt.Sprintf("auto:%d", p.Number), pr: p.Number, queued: true},
				fmt.Sprintf("#%d %s · %s", p.Number, p.Title, why))
		}
	}
}

func kidLine(k nilsson.Kid) string {
	var parts []string
	switch {
	case k.Role == "spec":
		parts = append(parts, "spec session")
	case k.Adopted:
		parts = append(parts, "adopted")
	}
	if k.Issue != 0 {
		parts = append(parts, strings.TrimSpace(fmt.Sprintf("#%d %s", k.Issue, k.Title)))
	} else if k.Title != "" {
		parts = append(parts, k.Title)
	}
	if k.State != "" {
		parts = append(parts, k.State)
	}

	if k.PR != 0 {
		parts = append(parts, fmt.Sprintf("PR #%d", k.PR))
	}
	return strings.Join(parts, " · ")
}

func kidNote(k nilsson.Kid) string {
	switch {
	case k.Asks != "" && k.Next != "":
		return k.Asks + " → next: " + k.Next
	case k.Next != "":
		return "next: " + k.Next
	}
	return k.Asks
}

func prStates(p gh.OpenPR, queued bool) []string {
	var s []string
	if p.IsDraft {
		s = append(s, "draft")
	}
	switch p.ChecksState {
	case "fail":
		s = append(s, "CI failing")
	case "pending":
		s = append(s, "CI running")
	}
	if p.ReviewDecision == "CHANGES_REQUESTED" {
		s = append(s, "changes requested")
	}
	if p.OpenThreads > 0 {
		s = append(s, fmt.Sprintf("%d open threads", p.OpenThreads))
	}
	switch p.MergeState {
	case "BEHIND":
		s = append(s, "behind main")
	case "DIRTY":
		s = append(s, "conflicts")
	}
	switch {
	case p.HasLabel(gh.NeedsHuman):
		s = append(s, "held for verification")
	case queued:
		s = append(s, "queued")
	case len(s) == 0:
		s = append(s, "ready")
	}
	return s
}

// agentGlyph marks a herdr agent state in herdr's own colours: working
// yellow, blocked red, done cyan, idle green, anything else grey. A tab with
// no agent gets none.
func agentGlyph(status string) glyph {
	switch status {
	case "":
		return glyph{}
	case "working":
		return glyph{"●", warnSt}
	case "blocked":
		return glyph{"▲", errSt}
	case "done":
		return glyph{"✔", doneSt}
	case "idle":
		return glyph{"○", okSt}
	}
	return glyph{"?", dim}
}

// prGlyph marks a PR's most pressing state, in prStates' terms.
func prGlyph(p gh.OpenPR, queued bool) glyph {
	switch {
	case p.IsDraft:
		return glyph{"◌", dim}
	case p.MergeState == "DIRTY", p.ChecksState == "fail":
		return glyph{"✘", errSt}
	case p.ReviewDecision == "CHANGES_REQUESTED", p.OpenThreads > 0:
		return glyph{"✎", errSt}
	case p.HasLabel(gh.NeedsHuman):
		return glyph{"⏸", warnSt}
	case queued:
		return glyph{"⇶", doneSt}
	case p.ChecksState == "pending":
		return glyph{"◐", warnSt}
	case p.MergeState == "BEHIND":
		return glyph{"↓", warnSt}
	}
	return glyph{"✔", okSt}
}

func carState(c nilsson.Car) string {
	var s string
	switch c.MergeState {
	case "BEHIND":
		return "behind main, waits its turn to be brought level"
	case "CLEAN", "HAS_HOOKS":
		s = "level with main, merging"
	case "BLOCKED", "UNSTABLE":
		s = "level with main"
	default:
		s = strings.ToLower(orDash(c.MergeState))
	}
	switch c.CI {
	case "running":
		s += ", CI running"
	case "failing":
		s += ", CI failing"
	case "passing":
		s += ", CI green"
	}
	return s
}

func orDash(s string) string {
	if s == "" {
		return "–"
	}
	return s
}
