package dash

import (
	"fmt"
	"sort"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// The board: one repo at a glance. Its two curated files give what only their
// writers know: herr-nilsson's decisions file (--decisions: goal, merge mode,
// waiting on you, plan, adopted sessions) and the dispatcher's sessions file
// (--sessions: sessions, PR owners). Everything else is read live: herdr tabs, open PRs, the merge train's
// status.json and needs-triage issues.

// Refresh cadence: files are checked every tick and redraw on change; herdr
// on this machine every ovLocalEvery ticks, other machines and GitHub every
// ovSlowEvery ticks.
const (
	ovTick       = time.Second
	ovLocalEvery = 5
	ovSlowEvery  = 30
)

type ovState struct {
	decisions  string // herr-nilsson's decisions file; "" = none
	sessions   string // the dispatcher's sessions file; "" = none
	doc        *nilsson.Doc
	docErr     string
	docStamp   string
	trainPath  string
	train      *nilsson.Train
	trainErr   string
	trainStamp string

	capLine, capErr  string // capacity.sh's line, or why it failed
	capHold, busyCap bool

	tabs     map[string][]nilsson.Tab // by machine label, "" = this machine
	herdrErr map[string]string        // by machine label; "machines" = the machine list
	prs      []gh.OpenPR
	prsErr   string
	triage   []gh.TriageIssue
	slowAt   time.Time // last GitHub/remote load started

	ticks                         int
	busyLocal, busyRemote, busyGH bool
	top                           int // first visible line
}

// ovRow is one entry of the Overview: pre-rendered lines and what acting on
// it targets. Rows without sel are headers and notes.
type ovRow struct {
	lines   []string
	sel     bool
	key     string
	tab     *nilsson.Tab     // place to act: enter focuses it
	agent   string           // kid to message
	machine string           // the kid's machine
	pr      int              // PR row
	queued  bool             // the PR is queued: auto-merge on or in the train's queue
	issue   int              // issue row
	wait    *nilsson.Waiting // waiting-on-you row
	head    bool             // a section header
}

// hasBoard reports whether tingfinn was given a board file to read.
func (m *Model) hasBoard() bool { return m.ov.decisions != "" || m.ov.sessions != "" }

// ovFiles re-reads the board files and the train's status.json when their
// stamps changed (or always with force) and reports whether any did. A board
// file that does not exist reads as empty.
func (m *Model) ovFiles(force bool) bool {
	changed := false
	if m.hasBoard() {
		if s := nilsson.Stamp(m.ov.decisions) + "|" + nilsson.Stamp(m.ov.sessions); force || s != m.ov.docStamp {
			m.ov.docStamp, changed = s, true
			m.ov.doc, m.ov.docErr = nil, ""
			d, err := nilsson.LoadBoard(m.ov.decisions, m.ov.sessions)
			if err != nil {
				m.ov.docErr = oneLine(err.Error())
			} else {
				m.ov.doc = &d
			}
		}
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
	return changed
}

// ovLoad starts the live loads: herdr on this machine (local), and herdr on
// other machines plus GitHub (slow). A load still running is not doubled.
func (m *Model) ovLoad(local, slow bool) tea.Cmd {
	var cmds []tea.Cmd
	h, repo, c := m.herdr, m.repo, m.c
	if local && !m.ov.busyLocal {
		m.ov.busyLocal = true
		cmds = append(cmds, func() tea.Msg {
			cx, cancel := ctx()
			defer cancel()
			tabs, err := h.Tabs(cx, "", repo)
			return applyMsg(func(m *Model) tea.Cmd {
				m.ov.busyLocal = false
				m.ovSetTabs("", tabs, err)
				return nil
			})
		})
	}
	if slow {
		m.ov.slowAt = time.Now()
	}
	if slow && !m.ov.busyRemote {
		m.ov.busyRemote = true
		cmds = append(cmds, func() tea.Msg {
			cx, cancel := ctx()
			defer cancel()
			ms, err := h.Machines(cx)
			got := map[string][]nilsson.Tab{}
			errs := map[string]error{}
			for _, mc := range ms {
				got[mc], errs[mc] = h.Tabs(cx, mc, repo)
			}
			return applyMsg(func(m *Model) tea.Cmd {
				m.ov.busyRemote = false
				for mc := range m.ov.tabs {
					if _, ok := got[mc]; !ok && mc != "" {
						delete(m.ov.tabs, mc)
					}
				}
				for mc := range m.ov.herdrErr {
					if _, ok := got[mc]; !ok && mc != "" && mc != "machines" {
						delete(m.ov.herdrErr, mc)
					}
				}
				m.ovSetErr("machines", err)
				for mc, tabs := range got {
					m.ovSetTabs(mc, tabs, errs[mc])
				}
				m.ovRebuild()
				return nil
			})
		})
	}
	if slow {
		cmds = append(cmds, m.capacityLoad())
	}
	if slow && !m.ov.busyGH {
		m.ov.busyGH = true
		cmds = append(cmds, func() tea.Msg {
			cx, cancel := ctx()
			defer cancel()
			prs, err := c.OpenPRs(cx)
			tri, terr := c.TriageIssues(cx)
			return applyMsg(func(m *Model) tea.Cmd {
				m.ov.busyGH = false
				m.ov.prsErr = ""
				if err != nil {
					m.ov.prsErr = oneLine(err.Error())
				} else {
					m.ov.prs = prs
				}
				if terr == nil {
					m.ov.triage = tri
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
		m.ov.tabs[machine] = tabs
	}
	m.ovRebuild()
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

// prOwner names who holds open PR n on the board files, in the merge train's
// order (as ownerTeller): the sessions file's kid listing it, its owners entry,
// an adopted session listing it, herr-nilsson by name in owners; then a
// waiting item about it, or the merge train when it is queued. "" when nobody
// does: the PR dangles.
func (m *Model) prOwner(n int, queued, held bool) string {
	d := m.ov.doc
	if d == nil {
		return ""
	}
	kid := func(adopted bool) string {
		for _, k := range d.Kids {
			if k.Adopted == adopted && k.PR == n && k.Name != "" {
				return k.Name
			}
		}
		return ""
	}
	o := d.Owners[n]
	for _, who := range []string{kid(false), o, kid(true)} {
		if who != "" && who != "herr-nilsson" {
			return who
		}
	}
	if o != "" {
		return o
	}
	for _, w := range d.Waiting {
		if w.PR == n {
			return "waiting on you"
		}
	}
	if held {
		return "verification"
	}
	if queued {
		return "merge train"
	}
	return ""
}

// onTrain reports whether PR n is in the merge train's queue, running or not.
func (m *Model) onTrain(n int) bool {
	t := m.ov.train
	if t == nil {
		return false
	}
	for _, c := range t.Queue {
		if c.PR == n {
			return true
		}
	}
	return false
}

type ovBuilder struct {
	rows []ovRow
	w    int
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
// snapshot's Markdown, which keeps the capacity and merge mode lines, each
// kid's state, PR and next step, and the merge train section that the screen
// shows as its dashboard.
func (m *Model) ovRows(w int, snap bool) []ovRow {
	b := &ovBuilder{w: w}
	d := m.ov.doc
	kidByAgent := map[string]nilsson.Kid{}
	kidIssue := map[int]bool{}
	if d != nil {
		for _, k := range d.Kids {
			kidByAgent[strings.ToLower(k.Name)] = k
			if k.Issue != 0 {
				kidIssue[k.Issue] = true
			}
		}
	}
	findTab := func(machine, label string) *nilsson.Tab {
		for _, t := range m.ov.tabs[machine] {
			if strings.EqualFold(t.Label, label) {
				return &t
			}
		}
		// pi renames a tab after its session title: fall back to the agent name in it
		for _, t := range m.ov.tabs[machine] {
			for _, a := range t.Agents {
				if strings.EqualFold(a, label) {
					return &t
				}
			}
		}
		return nil
	}

	// 0. Capacity; on the screen, the dashboard
	if snap {
		m.capacityRows(b)
	} else {
		m.dashRows(b)
	}

	// 1. Merge mode
	switch {
	case m.ov.docErr != "":
		b.line("doc-err", m.ov.docErr, errSt)
	case d == nil:
	case !snap: // on the dashboard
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
	// live that it has not listed yet (blocked agents, open wizard tabs).
	var waiting []nilsson.Waiting
	if d != nil {
		waiting = d.Waiting
	}
	live := m.liveWaiting(waiting)
	if d != nil || len(live) > 0 {
		if n := len(waiting) + len(live); n > 0 && !snap {
			b.headSt(fmt.Sprintf("▶ Waiting on you · %d", n), waitSt)
		} else {
			b.head("Waiting on you")
		}
		if len(waiting) == 0 && len(live) == 0 {
			b.line("wait-none", "nothing waits on you", okSt)
		}
		for i := range live {
			lw := live[i]
			place := fmt.Sprintf("[%d] %s", lw.tab.Pos, lw.tab.Label)
			if lw.wait.Machine != "" {
				place = lw.wait.Machine + " " + place
			}
			b.item(ovRow{key: "live-wait:" + lw.wait.Machine + ":" + lw.tab.ID, tab: lw.tab, wait: &lw.wait, machine: lw.wait.Machine},
				"▶ "+place+": "+lw.wait.What, "live from herdr; not on the decisions file yet")
		}
		for i := range waiting {
			wt := waiting[i]
			t := findTab(wt.Machine, wt.Tab)
			place := wt.Tab
			if t != nil {
				place = fmt.Sprintf("[%d] %s", t.Pos, t.Label)
			} else {
				place += " (no live tab)"
			}
			if wt.Machine != "" {
				place = wt.Machine + " " + place
			}
			note := wt.Unblocks
			if !wt.Since.IsZero() {
				note = strings.TrimPrefix(note+" · waited "+relTime(wt.Since), " · ")
			}
			if wt.Mail != "" {
				note = strings.TrimPrefix(note+" · from mail: "+wt.Mail, " · ")
			}
			b.item(ovRow{key: fmt.Sprintf("wait:%s:%s:%s", wt.Machine, wt.Tab, wt.What), tab: t, wait: &wt},
				"▶ "+place+": "+wt.What, note)
		}
	}

	// 2b. Upcoming: not actionable yet, so not Waiting.
	if d != nil && len(d.Upcoming) > 0 {
		b.head("Upcoming")
		for i, u := range d.Upcoming {
			s := u.What
			if u.WaitsFor != "" {
				s += " · waits for " + u.WaitsFor
			}
			b.line(fmt.Sprintf("upcoming:%d", i), s, plain)
		}
	}

	// 3. Tabs
	b.head("Tabs")
	errKeys := make([]string, 0, len(m.ov.herdrErr))
	for k := range m.ov.herdrErr {
		errKeys = append(errKeys, k)
	}
	sort.Strings(errKeys)
	for _, k := range errKeys {
		e := m.ov.herdrErr[k]
		if k != "" {
			e = k + ": " + e
		}
		b.line("herdr-err:"+k, e, errSt)
	}
	machines := []string{""}
	for mc := range m.ov.tabs {
		if mc != "" {
			machines = append(machines, mc)
		}
	}
	sort.Strings(machines[1:])
	seenKid := map[string]bool{}
	nTabs := 0
	for _, mc := range machines {
		for _, t := range m.ov.tabs[mc] {
			nTabs++
			t := t
			text := fmt.Sprintf("[%d] %s", t.Pos, t.Label)
			if mc != "" {
				text = mc + " " + text
			}
			place := text
			if t.Status != "" {
				text += " · " + t.Status
			}
			r := ovRow{key: "tab:" + mc + ":" + t.ID, tab: &t, machine: mc}
			var note string
			var kid *nilsson.Kid
			for _, a := range t.Agents {
				r.agent = a
				if k, ok := kidByAgent[strings.ToLower(a)]; ok {
					seenKid[strings.ToLower(a)] = true
					text += " · " + kidLine(k)
					note = kidNote(k)
					kid = &k
				}
			}
			// A tab left open after its session finished or its agent exited.
			var stale string
			if kid != nil && (kid.State == "gone" || kid.State == "done") {
				stale = " · finished, close the tab"
			} else if _, ok := kidByAgent[strings.ToLower(t.Label)]; ok && len(t.Agents) == 0 {
				stale = " · agent gone"
			}
			text, place = text+stale, place+stale
			if snap {
				b.iconItem(r, agentGlyph(t.Status), text, note)
			} else {
				b.tabLine(r, agentGlyph(t.Status), place, kid)
			}
		}
	}
	if d != nil {
		for _, k := range d.Kids {
			if seenKid[strings.ToLower(k.Name)] {
				continue
			}
			nTabs++
			text := k.Name + " (no tab"
			if k.Machine != "" {
				text += " on " + k.Machine
			}
			r := ovRow{key: "kid:" + k.Name, agent: k.Name, machine: k.Machine}
			if snap {
				b.iconItem(r, agentGlyph("unknown"), text+") · "+kidLine(k), kidNote(k))
			} else {
				b.tabLine(r, agentGlyph("unknown"), text+")", &k)
			}
		}
	}
	if nTabs == 0 && len(m.ov.herdrErr) == 0 {
		b.line("tabs-none", "no herdr workspace for this repo", dim)
	}

	// 4. Open PRs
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
		queued := p.AutoMerge || m.onTrain(p.Number)
		g, states := prGlyph(p, queued), prStates(p, queued)
		held := p.HasLabel(gh.NeedsHuman)
		switch owner := m.prOwner(p.Number, queued, held); {
		case d == nil:
		case owner == "":
			g, states = glyph{"!", errSt}, append([]string{"dangling: no owner"}, states...)
		default:
			states = append(states, "owner "+owner)
		}
		b.oneLine(ovRow{key: fmt.Sprintf("pr:%d", p.Number), pr: p.Number, queued: queued}, g,
			fmt.Sprintf("#%d %s (%s) · %s", p.Number, p.Title, p.Author, strings.Join(states, ", ")))
	}

	// 5. Plan ahead
	if d != nil && len(d.Plan) > 0 {
		b.head("Plan ahead")
		for i, p := range d.Plan {
			if !snap {
				b.planLine(fmt.Sprintf("plan:%d", i), i, p)
				continue
			}
			s := fmt.Sprintf("%d. %s", i+1, p.Item)
			if len(p.ParallelWith) > 0 {
				s += " (parallel with " + strings.Join(p.ParallelWith, ", ") + ")"
			}
			b.line(fmt.Sprintf("plan:%d", i), s, plain)
		}
	}

	// 6. Merge train; on the screen, the dashboard
	if snap {
		m.trainRows(b)
	}

	// 7. Needs triage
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

// liveWaiting is what herdr shows waiting on the user that listed does not
// name by tab: tabs whose agent is blocked, and open wizard tabs.
func (m *Model) liveWaiting(listed []nilsson.Waiting) []liveWait {
	named := map[string]bool{}
	for _, w := range listed {
		named[w.Machine+"\x00"+strings.ToLower(w.Tab)] = true
	}
	machines := make([]string, 0, len(m.ov.tabs))
	for mc := range m.ov.tabs {
		machines = append(machines, mc)
	}
	sort.Strings(machines)
	var out []liveWait
	for _, mc := range machines {
		for _, t := range m.ov.tabs[mc] {
			if named[mc+"\x00"+strings.ToLower(t.Label)] {
				continue
			}
			var what string
			switch {
			case isWizardTab(t.Label):
				what = "run the wizard"
			case t.Status == "blocked":
				what = "blocked, waits on you"
				if len(t.Agents) > 0 {
					what = t.Agents[0] + " is " + what
				}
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

func (m *Model) trainRows(b *ovBuilder) {
	t := m.ov.train
	b.head("Merge train")
	defer m.offTrainRows(b)
	switch {
	case m.ov.trainErr != "":
		b.line("train-err", m.ov.trainErr, errSt)
		return
	case t == nil:
		b.line("train-none", "no merge train has run for this repo", dim)
		return
	}
	state := "stopped"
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
		if p.AutoMerge && !m.onTrain(p.Number) {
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
