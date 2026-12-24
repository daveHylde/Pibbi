package dash

import (
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// The Priority board's ! and ↻: a ! first on the line of what needs attention
// (an incident, a tab without an owner, a stopped rollout), a ↻ at a session
// that still runs old code. i says what each is. What none of the lines is about
// is a line of its own under No issue.

const restartMark = "↻"

// about is what a problem concerns, by which the board places its !.
type about struct {
	Machine string `json:"machine,omitempty"` // "" = this machine
	Session string `json:"session,omitempty"` // its agent name
	Pane    string `json:"pane,omitempty"`
	Tab     string `json:"tab,omitempty"` // herdr tab id
	PR      int    `json:"pr,omitempty"`
	Issue   int    `json:"issue,omitempty"`
}

// about notes what the problem key, if there is one, concerns.
func (r *round) about(key string, a about) {
	if p := r.w.problems[key]; p != nil {
		p.About = &a
	}
}

// alert is one ! the board has to place.
type alert struct {
	key         string // its own line's, when it is on no other
	label, text string // as i shows it
	about       about
}

// alerts are the incidents, oldest first, the machines whose session logs
// cannot be read, and a stopped rollout, once per session it stopped at.
func (m *Model) alerts() []alert {
	m.loadWatch()
	w := &m.watch
	var out []alert
	for _, key := range w.incidents() {
		a := alert{key: "incident:" + key, label: "incident", text: w.problems[key].Text}
		if p := w.problems[key].About; p != nil {
			a.about = *p
		}
		out = append(out, a)
	}
	for _, mc := range slices.Sorted(maps.Keys(w.noLogs)) {
		out = append(out, alert{key: "no-logs:" + mc, label: "incident", text: noLogsText(mc, w.noLogs[mc])})
	}
	if r := m.ov.rollout; r.err != "" {
		a := alert{key: "rollout-err", label: "rollout", text: r.err}
		for _, s := range r.stopped {
			b := a
			// tingfinn is no session: it has no line.
			if s.agent != "tingfinn" && !isNilsson(s.agent) {
				b.about = about{Session: s.agent, Pane: s.pane}
			}
			out = append(out, b)
		}
		if len(r.stopped) == 0 {
			out = append(out, a)
		}
	}
	return out
}

// isNilsson reports whether a session is a herr-nilsson's own, which has no line.
func isNilsson(name string) bool { return strings.HasPrefix(name, "herr-nilsson") }

// rowMachine is the machine of the session a row is about.
func rowMachine(r ovRow) string {
	if r.tab != nil {
		return r.tab.Machine
	}
	return r.machine
}

// isRow reports whether r is the tab a concerns, by its pane or tab id.
func isRow(r ovRow, a about) bool {
	return r.tab != nil && rowMachine(r) == a.Machine &&
		(a.Pane != "" && slices.Contains(r.tab.Panes, a.Pane) || a.Tab != "" && r.tab.ID == a.Tab)
}

// isNamed reports whether r is the session a names.
func isNamed(r ovRow, a about) bool {
	return a.Session != "" && rowMachine(r) == a.Machine &&
		(strings.EqualFold(r.agent, a.Session) || r.tab != nil && hasAgent(r.tab.Agents, a.Session))
}

// sessionsOf are the rows of the sessions a line stands for.
func sessionsOf(l *boardLine) []ovRow {
	var out []ovRow
	for _, a := range l.sess {
		out = append(out, a.r)
	}
	if l.cell != nil {
		out = append(out, l.cell.r)
	}
	return append(out, l.r)
}

// linesOf are the lines that stand for a's session: by its pane or tab, else by
// its name.
func linesOf(lines []*boardLine, a about) []*boardLine {
	for _, is := range []func(ovRow, about) bool{isRow, isNamed} {
		var out []*boardLine
		for _, l := range lines {
			if slices.ContainsFunc(sessionsOf(l), func(r ovRow) bool { return is(r, a) }) {
				out = append(out, l)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	return nil
}

// lineAbout is the line a concerns: its issue's (a ticket's: its spec's), else
// its session's or tab's, else its PR's; nil when none is.
func (bd *boardData) lineAbout(lines []*boardLine, a about) *boardLine {
	byIssue := func(n int) *boardLine {
		want := bd.lineOf(n)
		if want == 0 {
			want = n
		}
		for _, l := range lines {
			if want != 0 && l.n == want {
				return l
			}
		}
		return nil
	}
	if l := byIssue(a.Issue); l != nil {
		return l
	}
	if on := linesOf(lines, a); len(on) > 0 {
		return on[0]
	}
	if a.PR == 0 {
		return nil
	}
	for _, l := range lines {
		if l.pr == a.PR || slices.ContainsFunc(l.r.under, func(r ovRow) bool { return r.pr == a.PR }) {
			return l
		}
	}
	for _, n := range bd.prIssues(a.PR) {
		if l := byIssue(n); l != nil {
			return l
		}
	}
	return nil
}

// markLines puts ! and ↻ on lines and returns a line for each alert that is
// about none of them.
func (m *Model) markLines(bd *boardData, lines []*boardLine, alerts []alert) []boardLine {
	var own []boardLine
	for _, l := range lines {
		for _, a := range append([]*actLine{l.cell}, l.sess...) {
			if a != nil && a.own == ownNone && a.r.tab != nil && !l.bad {
				l.bad = true
				l.marks = append(l.marks, [2]string{"no owner", clean1(a.detail)})
			}
		}
	}
	placed := map[string]bool{}
	for _, a := range alerts {
		if l := bd.lineAbout(lines, a.about); l != nil {
			l.bad = true
			if mark := [2]string{a.label, a.text}; !slices.Contains(l.marks, mark) {
				l.marks = append(l.marks, mark)
			}
			continue
		}
		if !placed[a.key] {
			placed[a.key] = true
			own = append(own, boardLine{r: ovRow{key: a.key, full: [][2]string{{a.label, a.text}}}, title: oneLine(a.text), open: true, bad: true})
		}
	}
	for _, l := range lines {
		bd.markParked(l)
	}
	for _, s := range m.ov.rollout.old {
		if isNilsson(s.agent) {
			continue
		}
		for _, l := range linesOf(lines, about{Session: s.agent, Pane: s.pane}) {
			switch {
			case s.stopped != "":
				l.restart = glyph{restartMark, errSt}
			case l.restart.mark == "":
				l.restart = glyph{restartMark, warnSt}
			}
			why := s.why
			if s.stopped != "" && s.stopped != why {
				why += "; the rollout stopped here: " + s.stopped
			}
			l.marks = append(l.marks, [2]string{"old code", clean1(s.name + ": " + why)})
		}
	}
	return own
}

// alertIssues is the board issues whose lines get a !, which the designer's
// board keeps whatever their labels.
func (m *Model) alertIssues(alerts []alert, board []forge.Issue, act []actLine, d *nilsson.Doc, ps *prSet) map[int]bool {
	bd := &boardData{d: d, ps: ps, screen: true, by: map[int]*forge.Issue{}}
	for i := range board {
		bd.by[board[i].Number] = &board[i]
	}
	out := map[int]bool{}
	for _, a := range act {
		if a.own == ownNone {
			out[bd.lineIssue(a)] = true
		}
	}
	for _, a := range alerts {
		if bd.by[a.about.Issue] != nil {
			out[a.about.Issue] = true
			continue
		}
		found := false
		for _, l := range act {
			if isRow(l.r, a.about) || isNamed(l.r, a.about) {
				out[bd.lineIssue(l)], found = true, true
			}
		}
		if !found && a.about.PR != 0 {
			for _, n := range bd.prIssues(a.about.PR) {
				out[n] = true
			}
		}
	}
	delete(out, 0)
	return out
}

// badText is what follows a line's ▶ in the first column: its !, under the
// number where the line has no ▶.
func (l boardLine) badText() string {
	switch {
	case !l.bad:
		return ""
	case l.mark.mark == "":
		return " !"
	}
	return "!"
}

// firstMark renders the first column's ▶ with its number and the red !.
func firstMark(mark glyph, bad string) string {
	s := ""
	if mark.mark != "" {
		s = mark.st.Render(mark.mark)
	}
	if bad != "" {
		s += strings.TrimSuffix(bad, "!") + errSt.Render("!")
	}
	return s
}

// noIssueGroup orders No issue: !, ▶ by number, dimmed ▶, sessions, upcoming
// items, messages, finished sessions.
func noIssueGroup(l boardLine) int {
	switch {
	case l.bad:
		return 0
	case l.r.wait != nil && l.r.rank > 0:
		return 1
	case l.r.wait != nil:
		return 2
	case l.planned:
		return 4
	case l.r.lines != nil:
		return 5
	case l.open:
		return 3
	}
	return 6
}

// headingCounts is the Priority board's heading counts after ▶.
func headingCounts(lines []boardLine) string {
	bad, old := 0, 0
	for _, l := range lines {
		if l.bad {
			bad++
		}
		if l.restart.mark != "" {
			old++
		}
	}
	s := ""
	if bad > 0 {
		s += " · ! " + strconv.Itoa(bad)
	}
	if old > 0 {
		s += " · " + restartMark + " " + strconv.Itoa(old)
	}
	return s
}
