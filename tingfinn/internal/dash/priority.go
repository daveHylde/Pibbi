package dash

import (
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// progSt is the sub-issue progress count's colour, GitHub's purple.
var progSt = lipgloss.NewStyle().Foreground(lipgloss.Color("#8957e5"))

// levelSt is a Priority level's heading style.
func levelSt(level string) lipgloss.Style {
	switch level {
	case "Urgent":
		return errSt.Bold(true)
	case "High":
		return warnSt.Bold(true)
	case "":
		return dim
	}
	return bold
}

// boardLine is one issue of the priority board: a root, or a sub-issue nested
// under its parent.
type boardLine struct {
	r      ovRow
	mark   glyph  // ▶ when it waits on you
	prefix string // tree branches, dimmed
	n      int
	title  string // as the line shows it: bd.title
	whole  string // the forge's title, for i and M
	open   bool
	done   int
	total  int
	sess   []*actLine // its sessions; the column shows the first
	pr     int
	hint   string // what it waits on: in i and the snapshot
	at     *place // where the order has it
}

// progress is sub-issue progress as "done/total"; "" without sub-issues.
func progress(done, total int) string {
	if total <= 0 {
		return ""
	}
	return fmt.Sprintf("%d/%d", done, total)
}

// boardPR is open PR n's icon in the PR column, one cell wide: prGlyph's, but
// "✓" (not "✔", which terminals draw wider) only when its CI passed and "·"
// when no CI state is known; "?" when n is not an open PR (or not loaded yet).
func boardPR(ps *prSet, n int) glyph {
	p, ok := ps.open(n)
	if !ok {
		return glyph{"?", dim}
	}
	g := prGlyph(p, ps.queued[n])
	if g.mark == "✔" {
		if p.ChecksState != "pass" {
			return glyph{"·", dim}
		}
		g.mark = "✓"
	}
	return g
}

// sessLabel is a session's name: its agent's, else its tab's ticket and title.
func sessLabel(s *actLine) string {
	if s.r.agent != "" {
		return s.r.agent
	}
	return strings.TrimSpace(s.refs + " " + s.title)
}

// boardData is what the board ties to each issue: its sessions, a waiting
// row, the decisions file's titles and hints.
type boardData struct {
	d      *nilsson.Doc
	ps     *prSet
	by     map[int]*forge.Issue
	sess   map[int][]*actLine
	off    []actLine
	waits  map[int]string
	active map[int]bool
	places map[int]place
	closed map[int]bool // closed issues of the whole board, filtered or not
}

// lineIssue is the board issue a session line works on: its kid's issue, the
// ticket its label leads with, else an issue its PR closes, a ticket its label
// or its PR's title names; 0 when none of them is on the board. Issues and
// PRs share one number space, so a PR number never matches an issue.
func (bd *boardData) lineIssue(l actLine) int {
	var cands []int
	if bd.d != nil && l.r.agent != "" {
		for _, k := range bd.d.Kids {
			if strings.EqualFold(k.Name, l.r.agent) && k.Issue != 0 {
				cands = append(cands, k.Issue)
			}
		}
	}
	cands = append(cands, firstNum(l.refs))
	cands = append(cands, bd.prIssues(l.pr)...)
	if bd.d != nil && l.r.agent != "" {
		for _, k := range bd.d.Kids {
			if strings.EqualFold(k.Name, l.r.agent) {
				cands = append(cands, branchNums(k.Branch)...)
			}
		}
	}
	p, ok := bd.ps.open(l.pr)
	if ok {
		cands = append(cands, branchNums(p.HeadRefName)...)
	}
	cands = append(cands, allNums(l.title)...)
	if ok {
		cands = append(cands, allNums(p.Title)...)
	}
	for _, n := range cands {
		if bd.drawn(n, map[int]bool{}) {
			return n
		}
	}
	return 0
}

// drawn reports whether issue n gets a line when it is active: an open
// top-level issue of the board, or a sub-issue its board parent lists, under
// a parent that is drawn.
func (bd *boardData) drawn(n int, seen map[int]bool) bool {
	i := bd.by[n]
	if i == nil || seen[n] {
		return false
	}
	seen[n] = true
	p := bd.by[i.Parent]
	if p == nil {
		return i.Open
	}
	return slices.Contains(p.Subs, n) && bd.drawn(p.Number, seen)
}

// branchNums is the issue numbers a branch names: each path segment that is
// a number or starts with "<n>-" (spec/3097-keys).
func branchNums(branch string) []int {
	var out []int
	for _, seg := range strings.Split(branch, "/") {
		lead, _, _ := strings.Cut(seg, "-")
		if n, err := strconv.Atoi(lead); err == nil && n > 0 {
			out = append(out, n)
		}
	}
	return out
}

// allNums is every #n in s, in order.
func allNums(s string) []int {
	var out []int
	for _, m := range anyRef.FindAllStringSubmatch(s, -1) {
		if n, err := strconv.Atoi(m[1]); err == nil {
			out = append(out, n)
		}
	}
	return out
}

var anyRef = regexp.MustCompile(`#(\d+)`)

// prIssues is what open PR n closes on merge.
func (bd *boardData) prIssues(n int) []int {
	if p, ok := bd.ps.open(n); ok {
		return p.Closes
	}
	return nil
}

// title is an issue's title on the board: its upcoming item's short, else
// the forge's.
func (bd *boardData) title(i *forge.Issue) string {
	if bd.d != nil {
		for _, u := range bd.d.Upcoming {
			if u.Issue == i.Number && strings.TrimSpace(u.Short) != "" {
				return clean1(u.Short)
			}
		}
	}
	return clean1(i.Title)
}

// hint is what issue n waits on, from the decisions file's upcoming item for
// it: its gate and afters, else its waits_for.
func (bd *boardData) hint(n int) string {
	for _, u := range bd.d.Upcoming {
		if u.Issue != n {
			continue
		}
		return upcomingNote(u)
	}
	return ""
}

// upcomingNote is what upcoming item u waits on: its gate and afters, else its
// waits_for; "" when nothing is recorded.
func upcomingNote(u nilsson.Upcoming) string {
	h := joinNote(clean1(u.Gate), afterNote("after ", u.After))
	if wf := waitsFor(u); h == "" && wf != "" {
		h = "← " + wf
	}
	return h
}

// isActive reports whether issue n, or a sub-issue under it, has a session,
// a PR, a waiting row or a place in the order: such a sub-issue is drawn nested; the rest only
// count in its parent's progress.
func (bd *boardData) isActive(n int, seen map[int]bool) bool {
	if v, ok := bd.active[n]; ok {
		return v
	}
	if seen[n] {
		return false
	}
	seen[n] = true
	_, v := bd.places[n]
	v = v || len(bd.sess[n]) > 0 || bd.waits[n] != "" || issuePR(bd.d, bd.ps, n) != 0
	for _, s := range bd.by[n].Subs {
		if _, ok := bd.by[s]; ok {
			v = bd.isActive(s, seen) || v
		}
	}
	bd.active[n] = v
	return v
}

// specPR is the open PR of spec n's branch, spec/<n>-….
func (bd *boardData) specPR(n int) (gh.OpenPR, bool) {
	for _, p := range bd.ps.prs {
		if strings.HasPrefix(p.HeadRefName, fmt.Sprintf("spec/%d-", n)) {
			return p, true
		}
	}
	return gh.OpenPR{}, false
}

// leftOf is what is left of a spec PR whose tickets have all landed: review
// (draft, changes requested, a review required or open threads), CI (draft or
// not passed) and always merge.
func leftOf(p gh.OpenPR) string {
	var left []string
	if p.IsDraft || p.ReviewDecision == "CHANGES_REQUESTED" || p.ReviewDecision == "REVIEW_REQUIRED" || p.OpenThreads > 0 {
		left = append(left, "review")
	}
	if p.IsDraft || p.ChecksState != "pass" {
		left = append(left, "CI")
	}
	return "left: " + strings.Join(append(left, "merge"), ", ")
}

// line is issue i's board line.
func (bd *boardData) line(i *forge.Issue, prefix string) boardLine {
	l := boardLine{r: ovRow{key: "board:" + strconv.Itoa(i.Number), issue: i.Number}, prefix: prefix, n: i.Number,
		title: bd.title(i), whole: clean1(i.Title), open: i.Open, done: i.Done, total: i.Total, hint: bd.hint(i.Number)}
	if p, ok := bd.specPR(i.Number); ok && i.Total > 0 {
		for _, s := range i.Subs {
			if !bd.closed[s] && slices.Contains(p.Landed, s) {
				l.done++
			}
		}
		if l.done = min(l.done, l.total); l.done == l.total {
			l.hint = joinNote(leftOf(p), l.hint)
		}
	}
	if p, ok := bd.places[i.Number]; ok {
		l.at, l.r.placed, l.r.next = &p, !p.started, p.next
	}
	if ss := bd.sess[i.Number]; len(ss) > 0 {
		l.sess = ss
		r := ss[0].r
		l.r.tab, l.r.agent, l.r.machine = r.tab, r.agent, r.machine
		l.pr = ss[0].pr
		l.hint = joinNote(ss[0].stale, l.hint)
	}
	if _, ok := bd.ps.open(l.pr); !ok {
		if n := issuePR(bd.d, bd.ps, i.Number); n != 0 {
			l.pr = n
		}
	}
	if p, ok := bd.ps.open(l.pr); ok {
		l.r.pr, l.r.queued = p.Number, bd.ps.queued[p.Number]
	}
	if w, ok := bd.waits[i.Number]; ok {
		if strings.HasPrefix(w, withYou) {
			l.mark = glyph{"▶", warnSt}
		}
		l.hint = joinNote(w, l.hint)
	}
	return l
}

// boardRows adds the priority board: per Priority level, top first, then
// unset, each open top-level issue of the forge's board on one line, its
// sub-issues with a session, PR, waiting row or place in the order nested
// under it. The order's issues carry their place and reason; those marked
// next stand first, under Next. Off board
// follows: the sessions and open PRs tied to no board issue.
//
// With the designer role the screen (not the snapshot, herr-nilsson's view)
// keeps only the issues labelled design and leaves Off board out.
func (m *Model) boardRows(b *ovBuilder, d *nilsson.Doc, ps *prSet, act []actLine, snap bool) {
	board, design := m.ov.board, !snap && m.ov.role == "designer"
	if design && board != nil {
		board = []forge.Issue{}
		for _, i := range m.ov.board {
			if slices.ContainsFunc(i.Labels, func(l string) bool { return strings.EqualFold(l, "design") }) {
				board = append(board, i)
			}
		}
	}
	if design {
		b.head("Priority board · design only")
	} else {
		b.head("Priority board")
	}
	headRow := len(b.rows) - 1
	if !design {
		board = m.withOrdered(board)
	}
	if m.ov.boardErr != "" {
		b.line("board-err", "board: "+m.ov.boardErr, errSt)
	}
	if d == nil {
		d = &nilsson.Doc{}
	}
	bd := &boardData{d: d, ps: ps, by: map[int]*forge.Issue{}, sess: map[int][]*actLine{}, waits: map[int]string{}, active: map[int]bool{}, places: m.places(), closed: map[int]bool{}}
	for _, i := range m.ov.board {
		bd.closed[i.Number] = !i.Open
	}
	for i := range board {
		bd.by[board[i].Number] = &board[i]
	}
	for i := range act {
		if n := bd.lineIssue(act[i]); n != 0 {
			bd.sess[n] = append(bd.sess[n], &act[i])
		} else {
			bd.off = append(bd.off, act[i])
		}
	}
	for _, w := range d.Waiting {
		if n := waitIssue(d, ps, w); n != 0 {
			hint := withYou + waitAction(w)
			if m.notReady(w) != "" {
				hint = "not ready for you: " + waitAction(w)
			}
			if old, ok := bd.waits[n]; !ok || !strings.HasPrefix(old, withYou) && strings.HasPrefix(hint, withYou) {
				bd.waits[n] = hint
			}
		}
	}

	levels := append([]string{}, forge.Levels...)
	known := map[string]bool{"": true}
	var roots []*forge.Issue
	for i := range board {
		is := &board[i]
		if !is.Open {
			continue
		}
		// Under a parent it is nested, unless the order has it and no line of
		// its parent's would show it.
		if _, ok := bd.by[is.Parent]; ok {
			if _, placed := bd.places[is.Number]; !placed || bd.drawn(is.Number, map[int]bool{}) {
				continue
			}
		}
		roots = append(roots, is)
		if !known[is.Priority] && !forge.IsLevel(is.Priority) {
			known[is.Priority] = true
			levels = append(levels, is.Priority)
		}
	}
	levels = append(levels, "")
	const nextLevel = "next" // no board level
	levels = append([]string{nextLevel}, levels...)

	var lines []boardLine
	var heads []boardHead
	var walk func(i *forge.Issue, lead string, seen map[int]bool)
	walk = func(i *forge.Issue, lead string, seen map[int]bool) {
		var subs []*forge.Issue
		for _, s := range i.Subs {
			if si := bd.by[s]; si != nil && !seen[s] && bd.isActive(s, map[int]bool{}) {
				subs = append(subs, si)
			}
		}
		for k, s := range subs {
			branch, next := "├─ ", "│  "
			if k == len(subs)-1 {
				branch, next = "└─ ", "   "
			}
			seen[s.Number] = true
			lines = append(lines, bd.line(s, lead+branch))
			walk(s, lead+next, seen)
		}
	}
	for _, lv := range levels {
		var in []*forge.Issue
		for _, r := range roots {
			if next := bd.places[r.Number].next; next && lv == nextLevel || !next && r.Priority == lv {
				in = append(in, r)
			}
		}
		// In the order's sequence; what it does not have keeps the board's, after.
		rank := func(i *forge.Issue) int {
			if p, ok := bd.places[i.Number]; ok {
				return p.rank
			}
			return len(bd.places)
		}
		slices.SortStableFunc(in, func(a, b *forge.Issue) int { return rank(a) - rank(b) })
		if len(in) == 0 {
			continue
		}
		name := lv
		switch name {
		case "":
			name = "No priority"
		case nextLevel:
			name = "Next"
		}
		heads = append(heads, boardHead{at: len(lines), text: fmt.Sprintf("%s · %d", name, len(in)), st: levelSt(lv)})
		for _, r := range in {
			lines = append(lines, bd.line(r, ""))
			walk(r, "", map[int]bool{r.Number: true})
		}
	}
	switch {
	case len(lines) > 0:
		_, repo, _ := strings.Cut(m.docRepo(), "/")
		layoutBoard(b, ps, clean1(repo), headRow, lines, heads, snap)
	case board == nil && m.ov.boardErr == "":
		b.line("board-wait", "loading…", dim)
	case design && board != nil:
		b.line("board-none", "no open design issues on the board", dim)
	case board != nil:
		b.line("board-none", "no open issues on the board", dim)
	}
	if !design {
		m.offBoardRows(b, ps, bd.off, snap)
	}
}

// maxBoardTitle caps the snapshot's issue column, so its last column keeps
// room; the screen has none.
const maxBoardTitle = 46

// boardHead is a Priority level's heading, drawn before line at.
type boardHead struct {
	at   int
	text string
	st   lipgloss.Style
}

// layoutBoard adds the board's lines in aligned columns (issue and title;
// progress; session; PR), each one line cut to the pane, a level heading
// before each group, and names the columns on the heading row. The title
// column gets all the other columns leave. The snapshot, read by herr-nilsson,
// caps it, names the workspace (repo: this machine's) or machine in the
// session column, and after the columns writes out the session names, the PR,
// what the line waits on and the order's reason.
func layoutBoard(b *ovBuilder, ps *prSet, repo string, headRow int, lines []boardLine, heads []boardHead, snap bool) {
	avail := max(4, b.w-2)
	pad := func(s string, w int) string { return s + strings.Repeat(" ", max(0, w-ansi.StringWidth(s))) }
	// posCell is the line's place in the order: its number in line, – waiting.
	placeW := 0
	for _, l := range lines {
		if l.at != nil {
			placeW = max(placeW, len(strconv.Itoa(l.at.n)))
		}
	}
	posCell := func(l boardLine) (string, lipgloss.Style) {
		switch {
		case placeW == 0:
			return "", dim
		case l.at == nil:
			return strings.Repeat(" ", placeW+1), dim
		}
		st, n := dim, "–"
		if l.at.next {
			st = warnSt
		}
		if l.at.n > 0 {
			n = strconv.Itoa(l.at.n)
		}
		return n + strings.Repeat(" ", placeW+1-ansi.StringWidth(n)), st
	}
	left := func(l boardLine) string {
		cell, _ := posCell(l)
		return cell + orSpace(l.mark.mark) + " " + l.prefix + "#" + strconv.Itoa(l.n) + " " + l.title
	}
	posW := 0
	for _, l := range lines {
		if l.sess != nil && l.sess[0].r.tab != nil {
			posW = max(posW, len(strconv.Itoa(l.sess[0].r.tab.Pos)))
		}
	}
	// sessText is the session cell without its state mark, which stands after
	// it: the tab index in brackets. In the snapshot the mark stands first, then
	// the index and the workspace (a remote tab: its machine, as the board reads
	// only the repo's workspace on each) cut to 5 characters.
	sessText := func(l boardLine) string {
		t := l.sess[0].r.tab
		if t == nil {
			return "no tab"
		}
		if !snap {
			return fmt.Sprintf("%*s", posW+2, "["+strconv.Itoa(t.Pos)+"]")
		}
		ws := repo
		if t.Machine != "" {
			ws = clean1(t.Machine)
		}
		return fmt.Sprintf("%*d %s", posW, t.Pos, ansi.Truncate(ws, 5, ""))
	}
	prs := make([]glyph, len(lines))
	col, progW, sessW, prW := 0, 0, 0, 0
	for i, l := range lines {
		if l.pr != 0 {
			prs[i], prW = boardPR(ps, l.pr), len("PR")
		}
		col = max(col, ansi.StringWidth(left(l)))
		if c := progress(l.done, l.total); c != "" {
			progW = max(progW, len(c), len("done"))
		}
		if l.sess != nil {
			sessW = max(sessW, 2+ansi.StringWidth(sessText(l)), len("session"))
		}
	}
	fixed := 0
	for _, w := range []int{progW, sessW, prW} {
		if w > 0 {
			fixed += w + 2
		}
	}
	if snap {
		// A reason takes more of the line than a hint does, so titles give way.
		room := 12
		if placeW > 0 {
			room = 34
		}
		col = min(col, maxBoardTitle+placeW, max(20, avail-fixed-room))
	} else {
		col = min(col, max(20, avail-fixed))
	}
	h := &b.rows[headRow].lines[0]
	hs := pad(*h, col)
	for _, c := range []struct {
		name string
		w    int
	}{{"done", progW}, {"session", sessW}, {"PR", prW}} {
		if c.w > 0 {
			hs += "  " + dim.Render(pad(c.name, c.w))
		}
	}
	*h = ansi.Truncate(strings.TrimRight(hs, " "), avail+1, "…")
	hi := 0
	for i, l := range lines {
		for ; hi < len(heads) && heads[hi].at == i; hi++ {
			b.rows = append(b.rows, ovRow{key: "board-level:" + heads[hi].text, lines: []string{heads[hi].st.Render(heads[hi].text)}})
		}
		refSt, titleStyle := titleSt, bold
		if !l.open {
			refSt, titleStyle = dim, dim
		}
		ref := "#" + strconv.Itoa(l.n)
		title := l.title
		if w := ansi.StringWidth(left(l)); w > col {
			title = ansi.Truncate(title, max(1, ansi.StringWidth(title)-(w-col)), "…")
		}
		cell, cellSt := posCell(l)
		lead := cell + orSpace(l.mark.mark) + " " + l.prefix + ref + " " + title
		s := cellSt.Render(cell) + l.mark.st.Render(orSpace(l.mark.mark)) + " " + dim.Render(l.prefix) + refSt.Render(ref) + " " + titleStyle.Render(title)
		s += strings.Repeat(" ", max(0, col-ansi.StringWidth(lead)))
		full := [][2]string{{"task", ref + " " + l.whole}}
		if progW > 0 {
			c := progress(l.done, l.total)
			if c != "" {
				full = append(full, [2]string{"done", c})
				s += "  " + progSt.Render(c)
			} else {
				s += "  "
			}
			s += strings.Repeat(" ", progW-len(c))
		}
		if sessW > 0 {
			cell := ""
			if l.sess != nil {
				g := l.sess[0].g
				if g.mark == "✔" { // terminals draw it wider than its cell
					g.mark = "✓"
				}
				if l.sess[0].done {
					g.st = dim
				}
				mark := g.st.Render(orSpace(g.mark))
				if snap {
					cell = mark + " " + sessText(l)
				} else {
					cell = sessText(l) + " " + mark
				}
			}
			s += "  " + pad(cell, sessW)
		}
		if prW > 0 {
			s += "  " + prs[i].st.Render(orSpace(prs[i].mark)) + strings.Repeat(" ", prW-1)
		}
		var names []string // what the narrow cells leave out
		for _, a := range l.sess {
			names = append(names, clean1(sessLabel(a)+" "+a.place))
			full = append(full, [2]string{"session", names[len(names)-1]})
		}
		if l.pr != 0 {
			pr, _ := ps.cell(l.pr)
			names = append(names, pr)
			full = append(full, [2]string{"PR", pr})
		}
		hint := l.hint
		if hint != "" {
			full = append(full, [2]string{"waits", hint})
		}
		if l.at != nil {
			full = append(full, [2]string{"order", l.at.reason})
			if l.mark.mark != "" { // what waits on you stays first
				hint = joinNote(hint, l.at.reason)
			} else {
				hint = joinNote(l.at.reason, hint)
			}
		}
		if snap {
			if last := joinNote(append(names, hint)...); last != "" {
				s += "  " + dim.Render(last)
			}
		}
		l.r.sel, l.r.full = true, full
		l.r.lines = []string{ansi.Truncate(strings.TrimRight(s, " "), avail+1, "…")}
		b.rows = append(b.rows, l.r)
	}
}

func orSpace(s string) string {
	if s == "" {
		return " "
	}
	return s
}

// offBoardRows adds Off board: the sessions tied to no board issue, then in
// the snapshot the open PRs nothing above shows, with their author and owner
// (a red ! when nobody owns one), in Current activity's columns under a dim heading.
func (m *Model) offBoardRows(b *ovBuilder, ps *prSet, lines []actLine, snap bool) {
	for _, p := range ps.prs {
		if !snap || ps.shown[p.Number] { // the screen has every PR under Pull requests
			continue
		}
		l := actLine{r: ovRow{key: fmt.Sprintf("pr:%d", p.Number), pr: p.Number, queued: ps.queued[p.Number]},
			g: glyph{"·", dim}, title: clean1(p.Title), pr: p.Number, place: "—"}
		if _, rest, _ := splitRefs(l.title); rest != "" {
			l.title = rest
		}
		l.title = strings.TrimSpace(strings.TrimSuffix(l.title, refsTail(l.title)))
		who := ""
		if m.ov.doc != nil {
			who = m.prOwner(p, ps)
			if who == "" {
				l.g, who = glyph{"!", errSt}, "needs an owner"
			} else {
				who = "owner " + who
			}
		}
		l.detail = joinNote(p.Author, who)
		l.prText, l.prSt = ps.cell(p.Number)
		lines = append(lines, l)
	}
	errKeys := make([]string, 0, len(m.ov.herdrErr))
	for k := range m.ov.herdrErr {
		if !snap { // the snapshot's Current activity names them
			errKeys = append(errKeys, k)
		}
	}
	if len(lines) == 0 && len(errKeys) == 0 {
		return
	}
	sort.Strings(errKeys)
	b.headSt(fmt.Sprintf("Off board · %d", len(lines)), dim)
	headRow := len(b.rows) - 1
	for _, k := range errKeys {
		e := m.ov.herdrErr[k]
		if k != "" {
			e = k + ": " + e
		}
		b.line("herdr-err:"+k, e, errSt)
	}
	layoutActivity(b, headRow, lines)
}
