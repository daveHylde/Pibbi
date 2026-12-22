package dash

import (
	"fmt"
	"strconv"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// Waiting on you as a table: one line per item, never wrapped, in
// herr-nilsson's order; what tingfinn finds itself follows, unranked.

// urgencyMark is the coloured block a waiting row starts with.
const urgencyMark = "█"

var greySt = lipgloss.NewStyle().Foreground(lipgloss.Color("8"))

// urgency reads a waiting row's urgency: its name, mark and meaning. A missing
// or unknown value has none, so it never reads as red.
func urgency(w nilsson.Waiting) (name string, mark glyph, means string) {
	switch strings.ToLower(strings.TrimSpace(w.Urgency)) {
	case "red":
		return "red", glyph{urgencyMark, errSt}, "holds up the release or other running work now"
	case "yellow":
		return "yellow", glyph{urgencyMark, warnSt}, "holds up something, not urgent"
	case "grey", "gray":
		return "grey", glyph{urgencyMark, greySt}, "holds up nothing"
	}
	return "", glyph{}, ""
}

// waitAction is what a waiting row asks: its action, else its full text
// without the ticket it leads with.
func waitAction(w nilsson.Waiting) string {
	if a := strings.TrimSpace(clean1(w.Action)); a != "" {
		return a
	}
	refs, rest, _ := splitRefs(w.What)
	if rest == "" {
		return refs
	}
	return rest
}

// waitIssue is the issue a waiting row is about: its issue, the ticket its
// what leads with, its kid's issue (by the row's tab), else the first issue
// its PR closes; 0 when it is about none.
func waitIssue(d *nilsson.Doc, ps *prSet, w nilsson.Waiting) int {
	if w.Issue != 0 {
		return w.Issue
	}
	if _, _, n := splitRefs(w.What); n != 0 {
		return n
	}
	if d != nil && w.Tab != "" {
		for _, k := range d.Kids {
			if k.Issue != 0 && (strings.EqualFold(k.Tab, w.Tab) || strings.EqualFold(k.Name, w.Tab)) {
				return k.Issue
			}
		}
	}
	if p, ok := ps.open(w.PR); ok && len(p.Closes) > 0 {
		return p.Closes[0]
	}
	return 0
}

// waitTab is the live tab a waiting row names, in the repo's workspace or
// another. gone is true only when every workspace of its machine was read since
// the decisions file changed and none has it.
func (m *Model) waitTab(w nilsson.Waiting) (t *nilsson.Tab, gone bool) {
	if w.Tab == "" {
		return nil, false
	}
	if t := nilsson.FindTab(m.ov.tabs[w.Machine], w.Tab); t != nil {
		return t, false
	}
	others, read := m.ov.others[w.Machine]
	if t := nilsson.FindTab(others, w.Tab); t != nil {
		return t, false
	}
	return nil, read && !m.ov.othersOld[w.Machine]
}

// waitingTabs is the live tabs waiting names, as machine + "\x00" + tab id.
func (m *Model) waitingTabs(waiting []nilsson.Waiting) map[string]bool {
	out := map[string]bool{}
	for _, w := range waiting {
		if t, _ := m.waitTab(w); t != nil {
			out[w.Machine+"\x00"+t.ID] = true
		}
	}
	return out
}

// waitPlace is where a waiting row is acted on: "[2] kid-a", with the
// workspace's number ("ws2 [1] docs") outside the repo's, after its machine.
func waitPlace(w nilsson.Waiting, t *nilsson.Tab, gone bool) string {
	place := orDash(w.Tab)
	switch {
	case t != nil:
		place = fmt.Sprintf("[%d] %s", t.Pos, t.Label)
		if t.Workspace != "" {
			n, _, _ := strings.Cut(strings.TrimPrefix(t.Workspace, "["), "]")
			place = "ws" + n + " " + place
		}
	case gone:
		place = "no live tab: " + place
	}
	if w.Machine != "" {
		place = w.Machine + " " + place
	}
	return clean1(place)
}

// waitLine is one table row before layout.
type waitLine struct {
	r                                   ovRow
	rank, action, place, task, unblocks string
}

// waitingRows adds Waiting on you: the decisions file's items in its order,
// ranked, then what liveWaiting finds, unranked. The snapshot has each item in
// full on its own line instead of the table.
func (m *Model) waitingRows(b *ovBuilder, d *nilsson.Doc, ps *prSet, snap bool) {
	var waiting []nilsson.Waiting
	if d != nil {
		waiting = d.Waiting
	}
	live := m.liveWaiting(waiting)
	if d == nil && len(live) == 0 {
		return
	}
	n := len(waiting) + len(live)
	if n > 0 && !snap {
		b.headSt(fmt.Sprintf("▶ Waiting on you · %d", n), waitSt)
	} else {
		b.head("Waiting on you")
	}
	if n == 0 {
		b.line("wait-none", "nothing waits on you", okSt)
		return
	}
	line := func(key, rank string, w nilsson.Waiting, t *nilsson.Tab, gone bool) waitLine {
		_, mark, _ := urgency(w)
		l := waitLine{r: ovRow{key: key, sel: true, tab: t, machine: w.Machine, wait: &w, mark: mark},
			rank: rank, action: waitAction(w), place: waitPlace(w, t, gone), unblocks: strings.TrimSpace(clean1(w.Unblocks))}
		if i := waitIssue(d, ps, w); i != 0 {
			l.task = "#" + strconv.Itoa(i)
		} else if w.PR != 0 {
			l.task = "PR #" + strconv.Itoa(w.PR)
		}
		return l
	}
	var lines []waitLine
	for i, w := range waiting {
		t, gone := m.waitTab(w)
		lines = append(lines, line(fmt.Sprintf("wait:%s:%s:%s", w.Machine, w.Tab, w.Text()), strconv.Itoa(i+1), w, t, gone))
	}
	for _, lw := range live {
		lines = append(lines, line("live-wait:"+lw.wait.Machine+":"+lw.tab.ID, "–", lw.wait, lw.tab, false))
	}
	if snap {
		for i, l := range lines {
			l.r.lines = []string{waitSnapshot(l, i >= len(waiting))}
			b.rows = append(b.rows, l.r)
		}
		return
	}
	layoutWaiting(b, lines, len(waiting))
}

// waitSnapshot is a waiting row in full on one line, for herr-nilsson.
func waitSnapshot(l waitLine, unranked bool) string {
	w := l.r.wait
	u, _, _ := urgency(*w)
	if u == "" {
		u = "not set"
	}
	s := l.rank + ". " + l.action
	parts := []string{"urgency " + u, "tab " + l.place}
	if unranked {
		s, parts = "– "+l.action, []string{"unranked: live from herdr, not on the decisions file yet", "tab " + l.place}
	}
	if l.task != "" {
		parts = append(parts, "task "+l.task)
	}
	if l.unblocks != "" {
		parts = append(parts, "unblocks "+l.unblocks)
	}
	if !w.Since.IsZero() {
		parts = append(parts, "waited "+relTime(w.Since))
	}
	if w.Mail != "" {
		parts = append(parts, "from mail: "+clean1(w.Mail))
	}
	if what := clean1(w.What); strings.TrimSpace(w.Action) != "" && strings.TrimSpace(what) != "" {
		parts = append(parts, "in full: "+what)
	}
	return s + " · " + strings.Join(parts, " · ")
}

// minWaitBlocks is the least an unblocks column is drawn at.
const minWaitBlocks = 8

// waitWidths shares r columns (gaps between the three included) between
// action, tab and unblocks of these natural widths. Unblocks gives way first
// and is 0 (not drawn) when too little is left; then the tab, then the action.
func waitWidths(r, action, tab, unblocks int) (a, t, u int) {
	a, t = action, tab
	if a+2+t > r {
		t = min(t, max(r*2/5, r-2-a))
		a = max(1, min(a, r-2-t))
	}
	if left := r - a - t - 4; unblocks > 0 && left >= min(unblocks, minWaitBlocks) {
		u = min(unblocks, left)
	}
	return a, t, u
}

// layoutWaiting adds the table: a line naming the columns, then the lines,
// each cut to its columns; those from ranked on follow an "unranked" line.
func layoutWaiting(b *ovBuilder, lines []waitLine, ranked int) {
	cut := func(s string, w int) string {
		s = ansi.Truncate(s, w, "…")
		return s + strings.Repeat(" ", max(0, w-ansi.StringWidth(s)))
	}
	rankW, actW, tabW, taskW, blkW := 1, len("action"), len("tab"), len("task"), 0
	for _, l := range lines {
		rankW = max(rankW, ansi.StringWidth(l.rank))
		actW = max(actW, ansi.StringWidth(l.action))
		tabW = max(tabW, ansi.StringWidth(l.place))
		taskW = max(taskW, ansi.StringWidth(l.task))
		blkW = max(blkW, ansi.StringWidth(l.unblocks))
	}
	if blkW > 0 {
		blkW = max(blkW, len("unblocks"))
	}
	avail := max(4, b.w-1)
	actW, tabW, blkW = waitWidths(avail-(2+rankW+2)-(2+taskW), actW, tabW, blkW)
	row := func(mark glyph, rank, action, place, task, unblocks string, cell func(col int, s string) string) string {
		s := " "
		if mark.mark != "" {
			s = mark.st.Render(mark.mark)
		}
		s += " " + cell(0, cut(rank, rankW)) + "  " + cell(1, cut(action, actW)) + "  " + cell(2, cut(place, tabW)) + "  " + cell(3, cut(task, taskW))
		if blkW > 0 {
			s += "  " + cell(4, cut(unblocks, blkW))
		}
		return ansi.Truncate(s, avail, "…")
	}
	head := func(_ int, s string) string { return dim.Render(s) }
	b.rows = append(b.rows, ovRow{key: "wait-cols", lines: []string{row(glyph{}, "#", "action", "tab", "task", "unblocks", head)}})
	sts := []lipgloss.Style{plain, bold, plain, titleSt, dim}
	for i, l := range lines {
		if i == ranked {
			b.rows = append(b.rows, ovRow{key: "wait-unranked", lines: []string{
				ansi.Truncate(dim.Render("  unranked: found by tingfinn, not on herr-nilsson's list yet"), avail, "…")}})
		}
		l.r.lines = []string{row(l.r.mark, l.rank, l.action, l.place, l.task, l.unblocks, func(col int, s string) string {
			if col == 0 && l.r.mark.mark != "" {
				return l.r.mark.st.Bold(true).Render(s)
			}
			return sts[col].Render(s)
		})}
		b.rows = append(b.rows, l.r)
	}
}

// waitDetail is a waiting row's every field, uncut, for the full-text box.
func (m *Model) waitDetail(r ovRow) [][2]string {
	w := *r.wait
	t, gone := r.tab, false
	if t == nil {
		t, gone = m.waitTab(w)
	}
	out := [][2]string{{"action", waitAction(w)}}
	add := func(k, v string) {
		if v = strings.TrimSpace(clean1(v)); v != "" {
			out = append(out, [2]string{k, v})
		}
	}
	if strings.TrimSpace(w.Action) != "" {
		add("in full", w.What)
	}
	if u, _, means := urgency(w); u != "" {
		add("urgency", u+": "+means)
	}
	place := waitPlace(w, t, gone)
	if t != nil && t.Workspace != "" {
		place += " (workspace " + t.Workspace + ")"
	}
	add("tab", place)
	if n := waitIssue(m.ov.doc, m.prSet(), w); n != 0 {
		task := "#" + strconv.Itoa(n)
		for _, i := range m.ov.board {
			if i.Number == n {
				task += " " + i.Title
			}
		}
		add("task", task)
	}
	if w.PR != 0 {
		add("PR", "#"+strconv.Itoa(w.PR))
	}
	add("unblocks", w.Unblocks)
	add("waited", relTime(w.Since))
	add("from mail", w.Mail)
	return out
}

// waitModal shows one waiting item in full; up and down scroll it, any other
// key closes it.
type waitModal struct {
	lines [][2]string
	top   int // the first body line drawn
}

func (w *waitModal) update(m *Model, msg tea.Msg) tea.Cmd {
	k, ok := msg.(tea.KeyMsg)
	if !ok {
		return nil
	}
	switch k.String() {
	case "up", "k":
		w.top--
	case "down", "j":
		w.top++
	default:
		m.modal = nil
	}
	return nil
}

func (w *waitModal) view(m *Model) string {
	width := clamp(m.w-8, 10, 90) // the box's border and padding take 6
	var body []string
	for _, l := range w.lines {
		label := fmt.Sprintf("%-9s ", l[0])
		for i, s := range wrapLines(l[1], width, "", strings.Repeat(" ", len(label)), plain) {
			if i == 0 {
				s = dim.Render(label) + s
			}
			body = append(body, s)
		}
	}
	foot := "any key closes"
	rows := max(1, m.h-8) // the title, the foot, a blank line by each, the border and its padding
	w.top = clamp(w.top, 0, max(0, len(body)-rows))
	if len(body) > rows {
		foot = fmt.Sprintf("↑↓ lines %d-%d of %d · any other key closes", w.top+1, w.top+rows, len(body))
		body = body[w.top : w.top+rows]
	}
	return titleSt.Render("Waiting on you") + "\n\n" + strings.Join(body, "\n") + "\n\n" + dim.Render(ansi.Truncate(foot, width, "…"))
}
