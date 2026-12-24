package dash

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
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
	mark   glyph    // ▶ when it waits on you
	cell   *actLine // the session column; nil = the first of sess
	prefix string   // tree branches, dimmed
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
	// On a spec's line, for i: the ticket of each session that is one's, and
	// what its tickets have.
	ticket  map[*actLine]int
	tickets [][2]string
	bad     bool  // it has a !
	restart glyph // ↻ when a session of it runs old code
	paused  bool  // a parked session of it is not the one the column shows
	// What stands where the order's number would: blockedMark, pendingMark or "".
	// The screen only; a number goes first.
	icon    string
	planned bool        // an upcoming item's own line under No issue
	marks   [][2]string // what these stand for, for i
}

// The screen's place icons, for work that cannot start.
const (
	blockedMark = "⊘" // another issue blocks it, or a merge or apply it waits for is not over
	pendingMark = "◷" // it waits for anything else
	triageMark  = "◇" // it needs triage; before the two above
)

// iconSays is what i says a place icon stands for.
var iconSays = map[string]string{blockedMark: "blocked by another issue", pendingMark: "pending", triageMark: "needs triage"}

// plannedIcon is the icon of what upcoming item u is about.
func plannedIcon(u nilsson.Upcoming) string {
	if len(u.After) > 0 {
		return blockedMark
	}
	return pendingMark
}

// plannedNote is what i says upcoming item u waits on.
func plannedNote(u nilsson.Upcoming) string {
	switch note := upcomingNote(u); {
	case note != "":
		return note
	case waitsOver(u):
		return "what it waited for is over"
	}
	return "no wait recorded"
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
	items  map[int][]*waitItem // what waits on the user about an issue
	waits  map[int]string
	active map[int]bool
	places map[int]place
	closed map[int]bool           // closed issues of the whole board, filtered or not
	screen bool                   // tickets have no line: see carrier
	triage map[int]bool           // on the screen, the issues that need triage
	under  map[int][]*forge.Issue // by the line that has them, the tickets with anything about them
	// The upcoming items of each issue, by planIssue.
	plans map[int][]nilsson.Upcoming
	// On the screen, why the session in each tab is parked, by parkedTabKey.
	parkedTabs map[string]string
}

// planIssue is the issue upcoming item u is about: its issue, else on the
// screen the #n its what leads with; 0 when none.
func (bd *boardData) planIssue(u nilsson.Upcoming) int {
	if u.Issue == 0 && bd.screen {
		_, _, n := splitRefs(u.What)
		return n
	}
	return u.Issue
}

// carrier is the issue whose line on the screen has what is about issue n: n
// itself, else for a spec's ticket the nearest issue above it with a line; 0
// when neither has one. A sub-issue with sub-issues of its own, one with no
// line above it and an issue without a parent have their own.
func (bd *boardData) carrier(n int, seen map[int]bool) int {
	i := bd.by[n]
	if i == nil || seen[n] {
		return 0
	}
	seen[n] = true
	if a := bd.carrier(i.Parent, seen); a != 0 {
		if (len(i.Subs) > 0 || i.Total > 0) && slices.Contains(bd.by[i.Parent].Subs, n) {
			return n
		}
		return a
	}
	if i.Open {
		return n
	}
	return 0
}

// lineOf is carrier from the start.
func (bd *boardData) lineOf(n int) int { return bd.carrier(n, map[int]bool{}) }

// lineIssue is the board issue a session line works on: its kid's issue, the
// ticket its label leads with, else an issue its PR closes, a ticket its label
// or its PR's title names, else the one a parked session's name has; 0 when none of them is on the board. Issues and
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
	if s := ownerName.FindStringSubmatch(l.r.agent); s != nil && l.parked != "" {
		n, _ := strconv.Atoi(s[1])
		cands = append(cands, n)
	}
	for _, n := range cands {
		if bd.drawn(n, map[int]bool{}) {
			return n
		}
	}
	return 0
}

// drawn reports whether what is about issue n gets on a line: on the screen
// one of its own or its spec's (carrier); in the snapshot its own when active,
// as an open top-level issue of the board, or a sub-issue its board parent
// lists, under a parent that is drawn.
func (bd *boardData) drawn(n int, seen map[int]bool) bool {
	if bd.screen {
		return bd.lineOf(n) != 0
	}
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
	for _, u := range bd.plans[i.Number] {
		if strings.TrimSpace(u.Short) != "" {
			return clean1(u.Short)
		}
	}
	return clean1(i.Title)
}

// hint is what issue n waits on, from the decisions file's upcoming items for
// it: each one's gate and afters, else its waits_for. The snapshot has the
// first item's only.
func (bd *boardData) hint(n int) string {
	var notes []string
	for _, u := range bd.plans[n] {
		notes = append(notes, upcomingNote(u))
		if !bd.screen {
			break
		}
	}
	return joinNote(notes...)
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
// a PR, a waiting row, a place in the order or, on the screen, an upcoming item: such a sub-issue is drawn nested; the rest only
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
	planned := bd.screen && len(bd.plans[n]) > 0
	v = v || planned || bd.triage[n] || len(bd.sess[n]) > 0 || bd.waits[n] != "" || len(bd.items[n]) > 0 || issuePR(bd.d, bd.ps, n) != 0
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
	if us := bd.plans[i.Number]; bd.screen && len(us) > 0 {
		for _, u := range us {
			if l.icon != blockedMark {
				l.icon = plannedIcon(u)
			}
		}
		if l.hint == "" {
			l.hint = plannedNote(us[max(0, slices.IndexFunc(us, waitsOver))])
		}
	}
	if p, ok := bd.places[i.Number]; ok {
		l.at, l.r.placed, l.r.next = &p, !p.started, p.next
		switch {
		case p.blocked:
			l.icon = blockedMark
		case p.n == 0 && l.icon == "":
			l.icon = pendingMark
		}
	}
	if bd.triage[i.Number] {
		l.icon = triageMark
	}
	if ss := bd.sess[i.Number]; len(ss) > 0 {
		slices.SortStableFunc(ss, awayLast)
		l.pr = ss[0].pr
		l.hint = joinNote(ss[0].stale, l.hint)
		l.sess = ss
	}
	if _, ok := bd.ps.open(l.pr); !ok {
		if n := issuePR(bd.d, bd.ps, i.Number); n != 0 {
			l.pr = n
		}
	}
	bd.fold(&l, i.Number)
	if len(l.sess) > 0 {
		slices.SortStableFunc(l.sess, awayLast)
		r := l.sess[0].r
		l.r.tab, l.r.agent, l.r.machine = r.tab, r.agent, r.machine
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

// awayLast sorts the parked sessions with no tab after the others: they hold a
// line's session cell only when no other session does.
func awayLast(a, b *actLine) int {
	away := func(l *actLine) int {
		if l.parked != "" && l.r.tab == nil {
			return 1
		}
		return 0
	}
	return away(a) - away(b)
}

// fold puts on l, issue n's line, what its tickets have: their sessions after
// its own, a PR when it has none, for i what each ticket is and waits on, and
// for messages what to find the line by.
func (bd *boardData) fold(l *boardLine, n int) {
	for _, t := range bd.under[n] {
		title := fmt.Sprintf("#%d %s", t.Number, clean1(t.Title))
		var notes []string
		var prs []int
		for _, a := range bd.sess[t.Number] {
			if l.ticket == nil {
				l.ticket = map[*actLine]int{}
			}
			l.ticket[a] = t.Number
			l.sess = append(slices.Clip(l.sess), a)
			notes, prs = append(notes, a.stale), append(prs, a.pr)
			r := a.r
			r.issue = t.Number
			l.r.under = append(l.r.under, r)
		}
		prs = append(prs, issuePR(bd.d, bd.ps, t.Number))
		l.r.under = append(l.r.under, ovRow{issue: t.Number})
		for _, pr := range prs {
			if p, ok := bd.ps.open(pr); ok {
				cell, _ := bd.ps.cell(p.Number)
				title += " · " + cell
				l.r.under = append(l.r.under, ovRow{pr: p.Number, issue: t.Number})
				if _, ok := bd.ps.open(l.pr); !ok {
					l.pr = p.Number
				}
				break
			}
		}
		if bd.triage[t.Number] {
			notes = append(notes, iconSays[triageMark])
		}
		notes = append(notes, bd.waits[t.Number], bd.hint(t.Number))
		if p, ok := bd.places[t.Number]; ok {
			notes = append(notes, p.reason)
		}
		l.tickets = append(l.tickets, [2]string{"ticket", joinNote(append([]string{title}, notes...)...)})
	}
}

// boardRows adds the priority board: per Priority level, top first, then
// unset, each open top-level issue of the forge's board on one line, its
// sub-issues with a session, PR, waiting row or place in the order nested
// under it. The order's issues carry their place (their reason is in i and the
// snapshot); those marked next stand first, under Next. In the snapshot Off
// board follows: the sessions and open PRs tied to no board issue.
//
// The screen has specs, not their tickets: what is about a ticket is on its
// spec's line (carrier). Work that cannot start has an icon where its place
// would stand (blockedMark, pendingMark). It marks what waits on the user with ▶ and its number:
// on that line, further items nested under it. Above the levels stands No issue: the
// items whose issue has no line, or that have none, the sessions tied to no
// board issue and the upcoming items with no line of their issue's.
//
// With the designer role the screen (not the snapshot, herr-nilsson's view)
// keeps only the issues labelled design or with a ▶, and of No issue the ▶.
func (m *Model) boardRows(b *ovBuilder, d *nilsson.Doc, ps *prSet, act []actLine, snap bool) {
	board, design := m.ov.board, !snap && m.ov.role == "designer"
	if d == nil {
		d = &nilsson.Doc{}
	}
	var items []waitItem
	ready := 0
	var triage map[int]bool
	if !snap {
		board, triage = m.withTriage(board)
		items, ready = m.waitItems(d, ps)
		m.sessionIssues(items, d, ps, act, board)
	}
	byIssue := map[int][]*waitItem{}
	for i := range items {
		if n := items[i].issue; n != 0 {
			byIssue[n] = append(byIssue[n], &items[i])
		}
	}
	var alerts []alert
	if !snap {
		alerts = m.alerts()
		for i := range act { // its ! is first on the line: the mark shows its state
			var notes []string
			for _, p := range d.Parked {
				if parkedIs(act[i].r, p) {
					notes = append(notes, parkedNote(p))
				}
			}
			if len(notes) > 0 {
				act[i].g, act[i].parked = parkedGlyph, joinNote(notes...)
			}
			if act[i].own == ownNone && act[i].r.tab != nil {
				act[i].g = agentGlyph(act[i].r.tab.Status)
			}
		}
	}
	if design && (m.ov.board != nil || len(triage) > 0) {
		keep := m.alertIssues(alerts, board, act, d, ps)
		for n := range byIssue {
			keep[n] = true
		}
		board = designBoard(board, keep)
	}
	title := func(counts string) string {
		s := "Priority board"
		if ready > 0 {
			s += fmt.Sprintf(" · %s %d", waitMark, ready)
		}
		s += counts
		if design {
			s += " · design only"
		}
		return s
	}
	b.head(title(""))
	headRow := len(b.rows) - 1
	if !design {
		board = m.withOrdered(board)
	}
	if !snap && m.ov.docErr != "" {
		b.line("doc-err", m.ov.docErr, errSt)
	}
	if m.ov.boardErr != "" {
		b.line("board-err", "board: "+m.ov.boardErr, errSt)
	}
	if !snap && m.ov.prsErr != "" {
		b.line("prs-err", "PRs: "+m.ov.prsErr, errSt)
	}
	if !snap && m.field.err != "" {
		b.line("messages-err", m.field.err, errSt)
	}
	bd := &boardData{d: d, ps: ps, screen: !snap, items: byIssue, by: map[int]*forge.Issue{}, sess: map[int][]*actLine{}, waits: map[int]string{}, active: map[int]bool{}, places: m.places(), closed: map[int]bool{}, under: map[int][]*forge.Issue{}, triage: triage, parkedTabs: map[string]string{}}
	for _, i := range m.ov.board {
		bd.closed[i.Number] = !i.Open
	}
	for i := range board {
		bd.by[board[i].Number] = &board[i]
	}
	bd.plans = map[int][]nilsson.Upcoming{}
	for _, u := range d.Upcoming {
		if n := bd.planIssue(u); n != 0 {
			bd.plans[n] = append(bd.plans[n], u)
		}
	}
	if !snap {
		act = bd.foldParked(act)
	}
	for i := range act {
		if a := act[i]; a.parked != "" && a.r.tab != nil {
			bd.parkedTabs[parkedTabKey(a.r)] = a.parked
		}
		if n := bd.lineIssue(act[i]); n != 0 {
			bd.sess[n] = append(bd.sess[n], &act[i])
		} else {
			bd.off = append(bd.off, act[i])
		}
	}
	if !snap {
		unseen := bd.parkedUnseen(act)
		for i := range unseen {
			if n := bd.lineIssue(unseen[i]); n != 0 {
				bd.sess[n] = append(bd.sess[n], &unseen[i])
			} else {
				bd.off = append(bd.off, unseen[i])
			}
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

	onLine := map[int][]*waitItem{} // byIssue by the line that has them
	if !snap {
		for i := range items {
			if n := bd.lineOf(items[i].issue); n != 0 {
				onLine[n] = append(onLine[n], &items[i])
			}
		}
		for i := range board {
			t := &board[i]
			if n := bd.lineOf(t.Number); n != 0 && n != t.Number && (bd.isActive(t.Number, map[int]bool{}) || bd.hint(t.Number) != "") {
				bd.under[n] = append(bd.under[n], t)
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
		// its parent's would show it. On the screen: unless no line above it
		// could have it.
		if bd.screen {
			if bd.lineOf(is.Parent) != 0 {
				continue
			}
		} else if _, ok := bd.by[is.Parent]; ok {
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
	rank := map[*waitItem]int{}
	for i := range items[:ready] {
		rank[&items[i]] = i + 1
	}
	drawn := map[*waitItem]bool{}
	issueLine := func(i *forge.Issue, prefix string) boardLine {
		l := bd.line(i, prefix)
		if !snap {
			l.mark = glyph{}
			if its := onLine[i.Number]; len(its) > 0 {
				l.attach(its[0], rank[its[0]], ps)
				drawn[its[0]] = true
			}
		}
		return l
	}
	var walk func(i *forge.Issue, lead string, seen map[int]bool)
	walk = func(i *forge.Issue, lead string, seen map[int]bool) {
		var subs []*forge.Issue
		for _, s := range i.Subs {
			si := bd.by[s]
			if si != nil && !seen[s] && (!bd.screen || bd.lineOf(s) == s) && (bd.isActive(s, map[int]bool{}) || len(bd.under[s]) > 0) {
				subs = append(subs, si)
			}
		}
		var more []*waitItem // its further items, above its sub-issues
		if its := onLine[i.Number]; len(its) > 1 {
			more = its[1:]
		}
		for k := range len(more) + len(subs) {
			branch, next := "├─ ", "│  "
			if k == len(more)+len(subs)-1 {
				branch, next = "└─ ", "   "
			}
			if k < len(more) {
				l := itemLine(more[k], rank[more[k]], ps)
				l.n, l.prefix = 0, lead+branch
				drawn[more[k]] = true
				lines = append(lines, l)
				continue
			}
			s := subs[k-len(more)]
			seen[s.Number] = true
			lines = append(lines, issueLine(s, lead+branch))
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
		order := func(i *forge.Issue) int {
			if p, ok := bd.places[i.Number]; ok {
				return p.rank
			}
			return len(bd.places)
		}
		slices.SortStableFunc(in, func(a, b *forge.Issue) int { return order(a) - order(b) })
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
			lines = append(lines, issueLine(r, ""))
			walk(r, "", map[int]bool{r.Number: true})
		}
	}
	switch {
	case m.ov.board == nil && m.ov.boardErr == "":
		b.line("board-wait", "loading…", dim)
	case len(lines) > 0 || m.ov.board == nil:
	case design:
		b.line("board-none", "no open design issues on the board", dim)
	default:
		b.line("board-none", "no open issues on the board", dim)
	}
	if !snap {
		lines, heads = m.noIssue(b.w, bd, items, rank, drawn, design, alerts, lines, heads)
		h := &ovBuilder{w: b.w}
		h.head(title(headingCounts(lines)))
		b.rows[headRow] = h.rows[0]
	}
	if len(lines) > 0 || len(heads) > 0 {
		repo := nilsson.RepoName(m.docRepo())
		layoutBoard(b, ps, clean1(repo), headRow, lines, heads, snap)
	}
	switch {
	case snap:
		m.offBoardRows(b, ps, bd.off)
	case len(m.ov.triage) >= gh.TriageLimit:
		b.line("triage-more", fmt.Sprintf("there may be more that need triage: %s was asked for %d", m.forge(), gh.TriageLimit), dim)
	}
}

// sessionIssues gives what tingfinn found itself, in a tab naming no issue,
// the issue of board its tab's session works on.
func (m *Model) sessionIssues(items []waitItem, d *nilsson.Doc, ps *prSet, act []actLine, board []forge.Issue) {
	bd := &boardData{d: d, ps: ps, screen: true, by: map[int]*forge.Issue{}}
	for i := range board {
		bd.by[board[i].Number] = &board[i]
	}
	for i := range items {
		it := &items[i]
		if !it.live || it.issue != 0 {
			continue
		}
		for _, a := range act {
			if a.r.tab != nil && a.r.tab.ID == it.r.tab.ID && a.r.machine == it.r.machine {
				it.issue = bd.lineIssue(a)
			}
		}
	}
}

// withTriage is a copy of board with the issues that need triage and are not on
// it added, and the triage list's labels on those that are (a ticket off the
// project comes without any); and the numbers of all that need triage.
func (m *Model) withTriage(board []forge.Issue) ([]forge.Issue, map[int]bool) {
	triage, at := map[int]bool{}, map[int]int{}
	for k, i := range board {
		at[i.Number] = k
	}
	out := slices.Clone(board)
	for _, x := range m.ov.triage {
		triage[x.Number] = true
		k, ok := at[x.Number]
		if !ok {
			k = len(out)
			out = append(out, forge.Issue{Number: x.Number, Title: x.Title, Open: true, OffBoard: true})
		}
		for _, l := range x.Labels {
			if !slices.Contains(out[k].Labels, l.Name) {
				out[k].Labels = append(slices.Clip(out[k].Labels), l.Name)
			}
		}
	}
	return out, triage
}

// designBoard is board's issues labelled design, and those marked (something
// waits on the user about them, or needs attention), with their parents, and the tickets of all these.
func designBoard(board []forge.Issue, marked map[int]bool) []forge.Issue {
	by := map[int]forge.Issue{}
	for _, i := range board {
		by[i.Number] = i
	}
	keep := map[int]bool{}
	for n := range marked {
		for i, ok := by[n]; ok && !keep[i.Number]; i, ok = by[i.Parent] {
			keep[i.Number] = true
		}
	}
	for _, i := range board {
		if slices.ContainsFunc(i.Labels, func(l string) bool { return strings.EqualFold(l, "design") }) {
			keep[i.Number] = true
		}
	}
	out := []forge.Issue{}
	for _, i := range board {
		if keep[i.Number] || keep[i.Parent] && len(i.Subs) == 0 && i.Total == 0 {
			out = append(out, i)
		}
	}
	return out
}

// noIssue puts No issue above the board's levels: the items with no line of
// their issue's, then the sessions Off board has, then the upcoming items whose
// issue has no line or that have none (planIssue), done sessions last and
// dimmed, all under what herdr could not tell. What is marked with a ! stands
// first. It marks every line, the levels' too.
// The designer's keeps only the items and the lines with a !.
func (m *Model) noIssue(w int, bd *boardData, items []waitItem, rank map[*waitItem]int, drawn map[*waitItem]bool,
	design bool, alerts []alert, lines []boardLine, heads []boardHead) ([]boardLine, []boardHead) {
	ps := bd.ps
	var top []boardLine
	for i := range items {
		if !drawn[&items[i]] {
			top = append(top, itemLine(&items[i], rank[&items[i]], ps))
		}
	}
	for _, a := range bd.off {
		top = append(top, sessionLine(a, ps))
	}
	has := map[int]bool{} // the issues with a line on the board
	for _, l := range lines {
		has[l.n] = true
	}
	for _, u := range bd.d.Upcoming {
		u.Issue = bd.planIssue(u)
		if n := bd.lineOf(u.Issue); n == 0 || !has[n] {
			top = append(top, plannedLine(u))
		}
	}
	var all []*boardLine
	for i := range lines {
		all = append(all, &lines[i])
	}
	for i := range top {
		all = append(all, &top[i])
	}
	own := m.markLines(bd, all, alerts)
	if design {
		top = slices.DeleteFunc(top, func(l boardLine) bool { return l.r.wait == nil && !l.bad })
	}
	for _, msg := range m.field.over { // the user's own: the designer's too
		top = append(top, boardLine{r: ovRow{key: fmt.Sprintf("message:%d", msg.ID), lines: msgLines(msg, w, "  ")}, open: true})
	}
	top = append(own, top...)
	slices.SortStableFunc(top, func(a, b boardLine) int { return noIssueGroup(a) - noIssueGroup(b) })
	var errs []ovRow
	if !design {
		eb := &ovBuilder{w: w}
		for _, k := range slices.Sorted(maps.Keys(m.ov.herdrErr)) {
			e := m.ov.herdrErr[k]
			if k != "" {
				e = k + ": " + e
			}
			eb.line("herdr-err:"+k, e, errSt)
		}
		errs = eb.rows
	}
	if len(top) == 0 && len(errs) == 0 {
		return lines, heads
	}
	for i := range heads {
		heads[i].at += len(top)
	}
	head := boardHead{text: fmt.Sprintf("No issue · %d", len(top)), st: bold, under: errs}
	return append(top, lines...), append([]boardHead{head}, heads...)
}

// attach makes it, numbered rank (0 = not ready), what l's line is about: a and
// i act on the item, and the session column shows its tab. An item with no live
// tab leaves the line its own session, when it has one; enter goes there only
// if that is on the item's machine or the item names no tab (ovEnter).
func (l *boardLine) attach(it *waitItem, rank int, ps *prSet) {
	_, mark, _ := urgency(*it.r.wait)
	switch {
	case rank == 0:
		mark = glyph{waitMark, dim}
	default:
		mark.mark = waitMark + strconv.Itoa(rank)
	}
	l.mark = mark
	own := l.r
	l.r.key, l.r.alt, l.r.wait, l.r.mark, l.r.rank = it.r.key, own.key, it.r.wait, mark, rank
	t := it.r.tab
	if t != nil || own.tab == nil && own.agent == "" {
		if own.tab == nil || own.tab.ID != t.ID || own.machine != it.r.machine {
			l.r.agent = ""
		}
		l.r.tab, l.r.machine = t, it.r.machine
	}
	switch {
	case t != nil:
		l.cell = &actLine{r: ovRow{tab: t}, g: agentGlyph(t.Status)}
	case len(l.sess) == 0:
		l.cell = &actLine{}
	}
	if p, ok := ps.open(it.r.wait.PR); ok && l.pr == 0 {
		l.pr, l.r.pr, l.r.queued = p.Number, p.Number, ps.queued[p.Number]
	}
}

// itemLine is an item's own line: its action as the title, its own tab.
func itemLine(it *waitItem, rank int, ps *prSet) boardLine {
	l := boardLine{r: ovRow{key: it.r.key}, n: it.issue, title: it.action, open: true}
	l.attach(it, rank, ps)
	l.r.alt = ""
	return l
}

// sessionLine is the No issue line of a session tied to no board issue.
func sessionLine(a actLine, ps *prSet) boardLine {
	name := a.title
	if a.long != "" {
		name = strings.TrimPrefix(a.long, a.refs+" ")
	}
	title := strings.TrimSpace(a.refs + " " + name)
	full := [][2]string{{"task", title}, {"session", strings.TrimSpace(sessLabel(&a) + " " + a.place)}}
	if a.detail != "" {
		full = append(full, [2]string{"detail", a.detail})
	}
	if a.pr != 0 {
		pr, _ := ps.cell(a.pr)
		full = append(full, [2]string{"PR", pr})
	}
	r := a.r
	r.full = full
	return boardLine{r: r, title: title, open: !a.done, pr: a.pr, cell: &a}
}

// plannedLine is the No issue line of an upcoming item whose issue has no line,
// or that has none: pending, whatever it waits for.
func plannedLine(u nilsson.Upcoming) boardLine {
	what := clean1(u.What)
	if u.Issue != 0 { // named once
		what = strings.TrimPrefix(what, fmt.Sprintf("#%d ", u.Issue))
	}
	title := clean1(u.Short)
	if title == "" {
		title = what
	}
	if u.Issue != 0 {
		what = fmt.Sprintf("#%d %s", u.Issue, what)
	}
	full := [][2]string{{"task", what}, {"waits", plannedNote(u)}}
	if also := alsoNote(u.Also); also != "" {
		full = append(full, [2]string{"also", also})
	}
	return boardLine{r: ovRow{key: fmt.Sprintf("upcoming:%d:%s", u.Issue, u.What), issue: u.Issue, full: full},
		n: u.Issue, title: title, open: true, icon: pendingMark, planned: true}
}

// maxBoardTitle caps the snapshot's issue column, so its last column keeps
// room; the screen has none.
const maxBoardTitle = 46

// boardHead is a Priority level's heading, drawn before line at.
type boardHead struct {
	at    int
	text  string
	st    lipgloss.Style
	under []ovRow // drawn under the heading, before its lines
}

// layoutBoard adds the board's lines in aligned columns (issue and title;
// progress; session; PR), each one line cut to the pane, a level heading
// before each group, and names the columns on the heading row. The title
// column gets all the other columns leave. The snapshot, read by herr-nilsson,
// caps it, names the workspace (repo: this machine's) or machine in the
// session column, and after the columns writes out the session names, the PR,
// what the line waits on and the order's reason. The screen starts each line
// with its ▶, the snapshot has it after the place in the order.
func layoutBoard(b *ovBuilder, ps *prSet, repo string, headRow int, lines []boardLine, heads []boardHead, snap bool) {
	avail := max(4, b.w-2)
	pad := func(s string, w int) string { return s + strings.Repeat(" ", max(0, w-ansi.StringWidth(s))) }
	// posText is the line's place in the order: its number in line, else its
	// icon; the snapshot has – for a waiting one.
	posText := func(l boardLine) string {
		switch {
		case l.at != nil && l.at.n > 0:
			return strconv.Itoa(l.at.n)
		case !snap:
			return l.icon
		case l.at != nil:
			return "–"
		}
		return ""
	}
	placeW := 0
	for _, l := range lines {
		placeW = max(placeW, ansi.StringWidth(posText(l)))
	}
	posCell := func(l boardLine) (string, lipgloss.Style) {
		if placeW == 0 {
			return "", dim
		}
		st := dim
		if l.at != nil && l.at.next {
			st = warnSt
		}
		return pad(posText(l), placeW+1), st
	}
	markW := 0 // the screen's ▶ column
	for _, l := range lines {
		if !snap {
			markW = max(markW, ansi.StringWidth(l.mark.mark+l.badText()))
		}
	}
	markCell := func(l boardLine) (before, after string) {
		switch {
		case snap:
			return "", orSpace(l.mark.mark) + " "
		}
		if placeW > 0 {
			after = " " // two cells between a place and what follows
		}
		if markW > 0 {
			before = pad(l.mark.mark+l.badText(), markW) + "  "
		}
		return before, after
	}
	ref := func(l boardLine) string {
		if l.n == 0 {
			return ""
		}
		return "#" + strconv.Itoa(l.n) + " "
	}
	for i := range lines { // a short may lead with the number the line already has
		if !snap && lines[i].n != 0 {
			lines[i].title = strings.TrimPrefix(lines[i].title, ref(lines[i]))
		}
	}
	left := func(l boardLine) string {
		cell, _ := posCell(l)
		before, after := markCell(l)
		return before + cell + after + l.prefix + ref(l) + l.title
	}
	cellOf := func(l boardLine) *actLine {
		if l.cell == nil && l.sess != nil {
			return l.sess[0]
		}
		return l.cell
	}
	posW := 0
	for _, l := range lines {
		if c := cellOf(l); c != nil && c.r.tab != nil {
			posW = max(posW, len(strconv.Itoa(c.r.tab.Pos)))
		}
	}
	// sessText is the session cell without its state mark, which stands after
	// it: the tab index in brackets. In the snapshot the mark stands first, then
	// the index and the workspace (a remote tab: its machine, as the board reads
	// only the repo's workspace on each) cut to 5 characters.
	sessText := func(l boardLine) string {
		t := cellOf(l).r.tab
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
		if cellOf(l) != nil {
			n := 2 + ansi.StringWidth(sessText(l))
			if l.restart.mark != "" {
				n += 2
			}
			if l.paused {
				n += 2
			}
			sessW = max(sessW, n, len("session"))
		}
	}
	if snap {
		col = min(col, maxBoardTitle+placeW)
	} else {
		fixed := 0
		for _, w := range []int{progW, sessW, prW} {
			if w > 0 {
				fixed += w + 2
			}
		}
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
	headsTo := func(i int) {
		for ; hi < len(heads) && heads[hi].at <= i; hi++ {
			b.rows = append(b.rows, ovRow{key: "board-level:" + heads[hi].text, lines: []string{heads[hi].st.Render(heads[hi].text)}})
			b.rows = append(b.rows, heads[hi].under...)
		}
	}
	defer func() { headsTo(len(lines)) }()
	for i, l := range lines {
		headsTo(i)
		if l.r.lines != nil { // a message brings its own
			l.r.sel = true
			b.rows = append(b.rows, l.r)
			continue
		}
		refSt, titleStyle := titleSt, bold
		if !l.open {
			refSt, titleStyle = dim, dim
		}
		title := l.title
		if w := ansi.StringWidth(left(l)); w > col {
			title = ansi.Truncate(title, max(1, ansi.StringWidth(title)-(w-col)), "…")
		}
		cell, cellSt := posCell(l)
		before, after := markCell(l)
		lead := before + cell + after + l.prefix + ref(l) + title
		s := cellSt.Render(cell)
		switch {
		case snap:
			s += l.mark.st.Render(orSpace(l.mark.mark)) + " "
		case before != "":
			s = firstMark(l.mark, l.badText()) + strings.TrimPrefix(before, l.mark.mark+l.badText()) + s + after
		default:
			s += after
		}
		s += dim.Render(l.prefix)
		if l.n != 0 {
			s += refSt.Render(strings.TrimSpace(ref(l))) + " "
		}
		s += titleStyle.Render(title)
		s += strings.Repeat(" ", max(0, col-ansi.StringWidth(lead)))
		full := [][2]string{{"task", ref(l) + l.whole}}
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
			if a := cellOf(l); a != nil {
				g := a.g
				if g.mark == "✔" { // terminals draw it wider than its cell
					g.mark = "✓"
				}
				if a.done {
					g.st = dim
				}
				mark := g.st.Render(orSpace(g.mark))
				if snap {
					cell = mark + " " + sessText(l)
				} else {
					cell = sessText(l) + " " + mark
					if l.paused {
						cell += " " + parkedGlyph.st.Render(parkedGlyph.mark)
					}
					if l.restart.mark != "" {
						cell += " " + l.restart.st.Render(l.restart.mark)
					}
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
			if n := l.ticket[a]; n != 0 {
				names[len(names)-1] += " · #" + strconv.Itoa(n)
			}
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
		full = append(full, l.tickets...)
		if snap {
			if last := joinNote(append(names, hint)...); last != "" {
				s += "  " + dim.Render(last)
			}
		}
		l.r.sel, l.r.bad, l.r.marks = true, l.badText(), l.marks
		if icon := posText(l); !snap && iconSays[icon] != "" {
			l.r.marks = append(slices.Clip(l.marks), [2]string{"place", icon + " " + iconSays[icon]})
		}
		if l.whole != "" { // an issue's line; the others bring their own
			l.r.full = full
		}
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

// offBoardRows adds the snapshot's Off board: the sessions tied to no board
// issue, then the open PRs nothing above shows, with their author and owner
// (a red ! when nobody owns one), in Current activity's columns under a dim heading.
func (m *Model) offBoardRows(b *ovBuilder, ps *prSet, lines []actLine) {
	for _, p := range ps.prs {
		if ps.shown[p.Number] {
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
	if len(lines) == 0 {
		return
	}
	b.headSt(fmt.Sprintf("Off board · %d", len(lines)), dim)
	headRow := len(b.rows) - 1
	layoutActivity(b, headRow, lines)
}
