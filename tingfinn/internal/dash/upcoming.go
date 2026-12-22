package dash

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// leadRefs is a leading run of ticket refs: "#3174", "#2987 #2871".
var leadRefs = regexp.MustCompile(`^#(\d+)(?:[\s,+/]+#\d+)*(?:\s|$)`)

// planRef is a ticket ref opening a parenthesis, "(#12)" or "(#12, parallel with #14)"; a plan step's last one is
// its issue, as the dispatcher reads it.
var planRef = regexp.MustCompile(`\(#(\d+)( in [\w.-]+/[\w.-]+)?`)

const upcomingLegend = "▶ with you  ○ planned/elsewhere  ◷ your slot"

// upLine is one line of the Upcoming section before layout.
type upLine struct {
	r      ovRow
	prefix string // tree branches, dimmed
	g      glyph  // a root's mark
	refs   string // in the accent
	title  string // bold
	pr     int    // its PR, in the PR column
	note   string // dimmed, in the note column
}

// splitRefs splits text into its leading ticket refs and the rest, and the
// first ref's number; no refs when they are stuck to text ("#12abc").
func splitRefs(text string) (refs, rest string, n int) {
	text = strings.TrimSpace(clean1(text))
	m := leadRefs.FindStringSubmatch(text)
	if m == nil {
		return "", text, 0
	}
	n, _ = strconv.Atoi(m[1])
	return strings.TrimSpace(m[0]), strings.TrimSpace(text[len(m[0]):]), n
}

// upcomingRows adds the Upcoming section: its count in the heading, then one
// selectable line per item, never wrapped, its ticket refs in the accent and
// its title bold, its PR (ps finds it, and marks it shown) and a dimmed note
// in shared columns. An item with an after hangs under its first after (the
// tree), found by issue among the other upcoming items, the waiting rows, the
// kids and the plan steps, each drawn once as a root; then the plan steps not
// in the tree and no kid's, as roots in plan order; then the user slots (a
// gate and no after on the board, ◷); then the rest (·) with what they wait for.
func (b *ovBuilder) upcomingRows(d *nilsson.Doc, ps *prSet) {
	us := d.Upcoming
	issue := make([]int, len(us))
	byIssue := map[int]int{}
	for i, u := range us {
		issue[i] = u.Issue
		if issue[i] == 0 {
			_, _, issue[i] = splitRefs(u.What)
		}
		if _, dup := byIssue[issue[i]]; issue[i] != 0 && !dup {
			byIssue[issue[i]] = i
		}
	}
	kids := map[int][]int{}  // upcoming item → its children
	roots := map[int][]int{} // outside issue → its children
	rootLine := map[int]upLine{}
	var rootOrder []int
	var top []int // items with no parent on the board
	for i, u := range us {
		if len(u.After) == 0 {
			top = append(top, i)
			continue
		}
		p := u.After[0].Issue
		if j, ok := byIssue[p]; ok && j != i {
			kids[j] = append(kids[j], i)
			continue
		}
		if _, seen := roots[p]; !seen {
			l, ok := b.upRoot(d, ps, p)
			if p == 0 || p == issue[i] || !ok {
				top = append(top, i)
				continue
			}
			rootOrder, rootLine[p] = append(rootOrder, p), l
		}
		roots[p] = append(roots[p], i)
	}

	var lines []upLine
	placed := make([]bool, len(us))
	var walk func(children []int, parentLane, indent string)
	walk = func(children []int, parentLane, indent string) {
		for k, i := range children {
			if placed[i] {
				continue
			}
			branch, more := "├─ ", "│  "
			if k == len(children)-1 {
				branch, more = "└─ ", "   "
			}
			l := b.upItem(us[i], i, issue[i], childNote(us[i], parentLane))
			l.pr = issuePR(d, ps, issue[i])
			l.prefix = indent + branch
			lines = append(lines, l)
			placed[i] = true
			walk(kids[i], us[i].Lane, indent+more)
		}
	}
	for _, p := range rootOrder {
		lines = append(lines, rootLine[p])
		walk(roots[p], "", "")
	}
	planRoots := 0
	for i, p := range d.Plan {
		n := boardIssue(p)
		if _, up := byIssue[n]; n != 0 && (up || rootLine[n].refs != "" || kidWorks(d, n)) {
			continue
		}
		l := planRoot(i, p, n)
		l.pr = issuePR(d, ps, n)
		lines = append(lines, l)
		planRoots++
	}
	topItem := func(i int, g glyph, note string) {
		l := b.upItem(us[i], i, issue[i], note)
		l.pr = issuePR(d, ps, issue[i])
		l.g = g
		lines = append(lines, l)
		placed[i] = true
		walk(kids[i], us[i].Lane, "")
	}
	for _, i := range top {
		if us[i].Gate != "" {
			topItem(i, glyph{"◷", doneSt}, joinNote(clean1(us[i].Gate), afterNote("after ", us[i].After), alsoNote(us[i].Also)))
		}
	}
	for _, i := range top {
		if us[i].Gate == "" {
			note := afterNote("← ", us[i].After)
			if wf := strings.TrimSpace(clean1(us[i].WaitsFor)); wf != "" {
				note = "← " + wf
			}
			topItem(i, glyph{"·", dim}, joinNote(note, alsoNote(us[i].Also)))
		}
	}
	// Items waiting on each other in a loop reach no root: each loop under its first item.
	for i := range us {
		if !placed[i] {
			topItem(i, glyph{"·", dim}, childNote(us[i], ""))
		}
	}

	if len(lines) == 0 {
		return
	}
	avail := max(4, b.w-2)
	col, prW := 0, 0
	cells := make([]string, len(lines))
	sts := make([]lipgloss.Style, len(lines))
	for i, l := range lines {
		col = max(col, ansi.StringWidth(l.left()))
		if l.pr != 0 {
			cells[i], sts[i] = ps.cell(l.pr)
			prW = max(prW, ansi.StringWidth(cells[i]))
		}
	}
	col = min(col, avail/2+1)
	head := "Upcoming · " + strconv.Itoa(len(us)+planRoots)
	b.head(head)
	legend := false
	for _, l := range lines {
		legend = legend || l.g.mark != "·"
	}
	if legend || prW > 0 {
		h := &b.rows[len(b.rows)-1].lines[0]
		*h += strings.Repeat(" ", max(0, col-ansi.StringWidth(head)))
		if prW > 0 {
			*h += "  " + dim.Render("PR"+strings.Repeat(" ", prW-2))
		}
		if legend {
			*h += "  " + dim.Render(upcomingLegend)
		}
		*h = ansi.Truncate(*h, avail+1, "…")
	}
	for i, l := range lines {
		s := dim.Render(l.prefix)
		if l.g.mark != "" {
			s += l.g.st.Render(l.g.mark) + " "
		}
		if l.refs != "" {
			s += titleSt.Render(l.refs)
			if l.title != "" {
				s += " "
			}
		}
		if l.title != "" {
			s += bold.Render(l.title)
		}
		if l.note != "" || cells[i] != "" {
			s += strings.Repeat(" ", max(0, col-ansi.StringWidth(l.left())))
		}
		if prW > 0 && (l.note != "" || cells[i] != "") {
			s += "  " + sts[i].Render(cells[i]) + strings.Repeat(" ", prW-ansi.StringWidth(cells[i]))
		}
		if l.note != "" {
			s += "  " + dim.Render(l.note)
		}
		l.r.sel = true
		l.r.lines = []string{ansi.Truncate(s, avail+1, "…")}
		b.rows = append(b.rows, l.r)
	}
}

// left is a line's text before its note.
func (l upLine) left() string {
	s := l.prefix
	if l.g.mark != "" {
		s += l.g.mark + " "
	}
	return s + strings.TrimSpace(l.refs+" "+l.title)
}

// upItem is upcoming item u (index i, ticket n) as a line: #n and its short
// title, else What split into its refs and the rest.
func (b *ovBuilder) upItem(u nilsson.Upcoming, i, n int, note string) upLine {
	refs, title, _ := splitRefs(u.What)
	if short := strings.TrimSpace(clean1(u.Short)); short != "" {
		title = short
	}
	if u.Issue != 0 && (refs == "" || n != firstNum(refs)) {
		refs = "#" + strconv.Itoa(u.Issue)
	}
	return upLine{r: ovRow{key: fmt.Sprintf("upcoming:%d", i), issue: n}, refs: refs, title: title, note: note}
}

func firstNum(refs string) int {
	_, _, n := splitRefs(refs)
	return n
}

// upRoot is the line for outside issue n that upcoming items wait on: the
// waiting row, kid or plan step with that issue; false when none has it.
func (b *ovBuilder) upRoot(d *nilsson.Doc, ps *prSet, n int) (upLine, bool) {
	l := upLine{r: ovRow{key: fmt.Sprintf("upcoming-root:%d", n), issue: n}, refs: "#" + strconv.Itoa(n)}
	kidTitle := func(match func(nilsson.Kid) bool) (nilsson.Kid, bool) {
		for _, k := range d.Kids {
			if match(k) {
				return k, true
			}
		}
		return nilsson.Kid{}, false
	}
	found := false
	for _, w := range d.Waiting {
		if waitIssue(d, ps, w) == n {
			unready := b.notReady != nil && b.notReady(w) != ""
			if found && unready {
				continue // the first one stands unless a ready one follows
			}
			found = true
			l.g, l.title, l.note, l.pr = glyph{"▶", warnSt}, waitAction(w), "with you now", w.PR
			if l.pr == 0 {
				l.pr = issuePR(d, ps, n)
			}
			if !unready {
				return l, true
			}
			l.g, l.note = glyph{notReadyMark, dim}, "not ready for you"
		}
	}
	if found {
		return l, true
	}
	if k, ok := kidTitle(func(k nilsson.Kid) bool { return k.Issue == n }); ok {
		l.g, l.title, l.note, l.pr = glyph{"○", dim}, clean1(k.Title), clean1(k.State), issuePR(d, ps, n)
		return l, true
	}
	for i, p := range d.Plan {
		if boardIssue(p) == n {
			pl := planRoot(i, p, n)
			pl.r, pl.pr = l.r, issuePR(d, ps, n)
			return pl, true
		}
	}
	return l, false
}

// boardIssue is planIssue for this repo's board: 0 for another repo's step, "(#12 in o/tools)", whose number would
// name this repo's issue.
func boardIssue(p nilsson.Plan) int {
	ms := planRef.FindAllStringSubmatch(clean1(p.Item), -1)
	if ms != nil && ms[len(ms)-1][2] != "" {
		return 0
	}
	return planIssue(p)
}

// planIssue is a plan step's own ticket, as the dispatcher reads it; 0 with none.
func planIssue(p nilsson.Plan) int {
	ms := planRef.FindAllStringSubmatch(clean1(p.Item), -1)
	if ms == nil {
		return 0
	}
	n, _ := strconv.Atoi(ms[len(ms)-1][1])
	return n
}

// planRoot is plan step i (ticket n) as a root line: its prose without the
// trailing references, noted with its step number and what it runs beside.
func planRoot(i int, p nilsson.Plan, n int) upLine {
	item := clean1(p.Item)
	title := strings.TrimSpace(item[:refsStart(item)])
	if refs, rest, _ := splitRefs(title); refs != "" {
		title = rest
	}
	l := upLine{r: ovRow{key: fmt.Sprintf("upcoming-plan:%d", i), issue: n}, g: glyph{"○", dim}, title: title}
	if n != 0 {
		l.refs = "#" + strconv.Itoa(n)
	}
	l.note = fmt.Sprintf("plan step %d", i+1)
	if len(p.ParallelWith) > 0 {
		l.note += " · parallel with " + strings.Join(p.ParallelWith, ", ")
	}
	return l
}

// kidWorks reports whether a kid works on issue n.
func kidWorks(d *nilsson.Doc, n int) bool {
	for _, k := range d.Kids {
		if k.Issue == n {
			return true
		}
	}
	return false
}

// issuePR is issue n's PR: the one its kid or waiting row lists, else an open
// PR naming it; 0 with none.
func issuePR(d *nilsson.Doc, ps *prSet, n int) int {
	if n == 0 {
		return 0
	}
	for _, k := range d.Kids {
		if k.Issue == n && k.PR != 0 {
			return k.PR
		}
	}
	for _, w := range d.Waiting {
		if w.PR != 0 && waitIssue(d, ps, w) == n {
			return w.PR
		}
	}
	return ps.forIssue(n)
}

// afterNote is lead and an item's afters ("#7 merge, #8 apply"); "" with none.
func afterNote(lead string, after []nilsson.After) string {
	var s []string
	for _, a := range after {
		if a.Issue != 0 {
			s = append(s, strings.TrimSpace(fmt.Sprintf("#%d %s", a.Issue, clean1(a.On))))
		}
	}
	if len(s) == 0 {
		return ""
	}
	return lead + strings.Join(s, ", ")
}

// childNote is what an item in a tree waits on: how it follows its parent,
// its gate, its lane where the parent's differs, its other afters and tickets.
func childNote(u nilsson.Upcoming, parentLane string) string {
	var on string
	if len(u.After) > 0 && u.After[0].On != "" {
		on = "on " + clean1(u.After[0].On)
	}
	if g := clean1(u.Gate); g != "" {
		on = strings.TrimPrefix(on+" + "+g, " + ")
	}
	parts := []string{on}
	if u.Lane != "" && u.Lane != parentLane {
		parts = append(parts, clean1(u.Lane))
	}
	parts = append(parts, afterNote("after ", u.After[min(1, len(u.After)):]), alsoNote(u.Also))
	return joinNote(parts...)
}

// alsoNote is "+#a #b" for an item's other tickets.
func alsoNote(also []int) string {
	if len(also) == 0 {
		return ""
	}
	s := make([]string, len(also))
	for i, n := range also {
		s[i] = "#" + strconv.Itoa(n)
	}
	return "+" + strings.Join(s, " ")
}

// joinNote joins the non-empty parts with " · ".
func joinNote(parts ...string) string {
	var out []string
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	return strings.Join(out, " · ")
}
