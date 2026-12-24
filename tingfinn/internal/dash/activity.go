package dash

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// noteFresh is how long a merge-order note counts after its last write: the gate writes it and the train
// freshens it each round it can check it.
const noteFresh = 15 * time.Minute

// prSet is the open PRs as the board's sections find them: by number, by an
// issue they name, and which a section has shown. A nil set knows no PRs.
type prSet struct {
	prs    []gh.OpenPR
	queued map[int]bool // auto-merge on or in the train's queue
	shown  map[int]bool
	read   bool // the open PRs were read once: else no session reads as having none
	// noted is each open PR's merge-order wait while the ready gate's note of it is in the train's state dir
	// and fresh (noteFresh).
	noted map[int]string
	held  *holdings // each session's open PRs, once asked for (Model.holdings)
}

func (m *Model) prSet() *prSet {
	s := &prSet{prs: m.ov.prs, queued: map[int]bool{}, noted: map[int]string{}, shown: map[int]bool{}, read: m.ov.prs != nil || m.ov.prsRead}
	for _, p := range m.ov.prs {
		s.queued[p.Number] = p.AutoMerge || m.onTrain(p)
		// No note reads as no wait, and so does one the train has not been able to check for noteFresh.
		path := filepath.Join(nilsson.TrainDir(m.repo), fmt.Sprintf("waiting-%d", p.Number))
		if info, err := os.Stat(path); err != nil || time.Since(info.ModTime()) > noteFresh {
			continue
		}
		if b, err := os.ReadFile(path); err == nil {
			s.noted[p.Number] = oneLine(strings.TrimSpace(string(b)))
		}
	}
	return s
}

func (s *prSet) open(n int) (gh.OpenPR, bool) {
	if s != nil {
		for _, p := range s.prs {
			if p.Number == n {
				return p, true
			}
		}
	}
	return gh.OpenPR{}, false
}

// isOpen reports whether PR n is open.
func (s *prSet) isOpen(n int) bool {
	_, ok := s.open(n)
	return ok
}

// forIssue is the first open PR that closes #n, whose title names #n or whose
// branch has a path segment that is n or starts with "n-" (agent/3097-keys);
// 0 when none does.
func (s *prSet) forIssue(n int) int {
	if s == nil || n == 0 {
		return 0
	}
	for _, p := range s.prs {
		if worksOn(p, n) || hasNum(p.Title, n) {
			return p.Number
		}
	}
	return 0
}

// worksOn reports whether PR p closes #n or its branch names n. A title that
// names #n is weaker: it may only mention it.
func worksOn(p gh.OpenPR, n int) bool {
	return n != 0 && (slices.Contains(p.Closes, n) || branchHas(p.HeadRefName, n))
}

// forBranch is the open PR from branch; 0 when none is.
func (s *prSet) forBranch(branch string) int {
	if s == nil || branch == "" {
		return 0
	}
	for _, p := range s.prs {
		if p.HeadRefName == branch {
			return p.Number
		}
	}
	return 0
}

// hasNum reports whether s holds n not inside a longer number, after a # when hash.
func hasNum(s string, n int) bool {
	ns := "#" + strconv.Itoa(n)
	isDigit := func(b byte) bool { return b >= '0' && b <= '9' }
	for i := 0; ; {
		j := strings.Index(s[i:], ns)
		if j < 0 {
			return false
		}
		at, end := i+j, i+j+len(ns)
		if end == len(s) || !isDigit(s[end]) {
			return true
		}
		i = at + 1
	}
}

// branchHas reports whether a path segment of branch is n or starts with "n-".
func branchHas(branch string, n int) bool {
	ns := strconv.Itoa(n)
	for _, seg := range strings.Split(branch, "/") {
		if seg == ns || strings.HasPrefix(seg, ns+"-") {
			return true
		}
	}
	return false
}

// cell is PR n as a PR column shows it, "#n" and its most pressing state in its
// colour; "—" without one, "#n" alone when it is not open (or not loaded yet).
// It marks n shown.
func (s *prSet) cell(n int) (string, lipgloss.Style) {
	if n == 0 {
		return "—", dim
	}
	p, ok := s.open(n)
	if !ok {
		return "#" + strconv.Itoa(n), dim
	}
	if s.shown != nil {
		s.shown[n] = true
	}
	state, st := prCellState(p, s.queued[n])
	return fmt.Sprintf("#%d %s", n, state), st
}

// prCellState is a PR's most pressing state in a few words, in prGlyph's order.
func prCellState(p gh.OpenPR, queued bool) (string, lipgloss.Style) {
	switch {
	case p.IsDraft:
		return "draft", dim
	case p.MergeState == "DIRTY":
		return "conflict", errSt
	case p.ChecksState == "fail":
		return "CI ✗", errSt
	case p.ReviewDecision == "CHANGES_REQUESTED", p.OpenThreads > 0:
		return "changes", errSt
	case p.HasLabel(gh.NeedsHuman):
		return "held for verify", warnSt
	case queued:
		return "queued", doneSt
	case p.ChecksState == "pending":
		return "CI …", warnSt
	case p.MergeState == "BEHIND":
		return "behind", warnSt
	case p.ChecksState == "pass":
		return "CI ✓", okSt
	}
	return "ready", okSt
}

// actLine is one line of Current activity before layout.
type actLine struct {
	r      ovRow
	g      glyph
	refs   string // in the accent
	title  string // bold
	long   string // its session's full title, which title shortens; "" without one
	pr     int
	prText string // the PR column
	prSt   lipgloss.Style
	place  string // "[3]", "Remote [1]", "no tab"
	detail string // dimmed
	stale  string // why its tab has no owner: "finished, close the tab", "agent gone", …
	done   bool   // dimmed whole, at the bottom
	snap   string // the snapshot's line and note
	note   string
	own    tabOwn // a tab's owner, as the watch reads it
	kidPR  int    // the PR its session lists
	kid    bool   // a session (sessions file or adopted) runs in its tab
	parked string // on the screen, why it is parked: "name: reason"; "" when it is not
}

// tabOwn is who owns a tab: every tab is a session working, a Waiting on you
// item or the user's own, else herr-nilsson hears of it (watch.go).
type tabOwn int

const (
	ownOK   tabOwn = iota // working, idle with an open PR, named by a Waiting row, its issue on Waiting or Upcoming, or theirs
	ownIdle               // a session idle with none of its PRs open, its issue on neither Waiting nor Upcoming
	ownGone               // a session's tab whose agent is gone
	ownWait               // waits on the user (a wizard tab, a blocked agent) but no Waiting row names it
	ownDone               // a done session's tab, still open
	ownNone               // unaccounted: no session, no Waiting row, not the user's
)

// parkedIssues is the issues with a Waiting row or an Upcoming item: their
// session idles rightly.
func parkedIssues(d *nilsson.Doc, ps *prSet) map[int]bool {
	parked := map[int]bool{}
	if d == nil {
		return parked
	}
	for _, w := range d.Waiting {
		parked[waitIssue(d, ps, w)] = true
	}
	for _, u := range d.Upcoming {
		_, _, n := splitRefs(u.What)
		parked[n], parked[u.Issue] = true, true
		for _, n := range u.Also {
			parked[n] = true
		}
	}
	delete(parked, 0)
	return parked
}

// activity is a line per tab of the repo's workspace but herr-nilsson's own,
// then per kid with no tab, done ones last; each with the PR found for it.
func (m *Model) activity(d *nilsson.Doc, ps *prSet) []actLine {
	var kids []nilsson.Kid
	if d != nil {
		kids = d.Kids
	}
	isKid := func(name string) bool {
		for _, k := range kids {
			if strings.EqualFold(k.Name, name) {
				return true
			}
		}
		return false
	}
	self := m.nilssonAgent()
	owned := map[string]bool{} // a Waiting row's tab (waitingTabs)
	parked := parkedIssues(d, ps)
	if d != nil {
		owned = m.waitingTabs(d.Waiting)
	}

	machines := []string{""}
	for mc := range m.ov.tabs {
		if mc != "" {
			machines = append(machines, mc)
		}
	}
	sort.Strings(machines[1:])
	seen := map[string]bool{}
	var out []actLine
	for _, mc := range machines {
		for _, t := range m.ov.tabs[mc] {
			if strings.EqualFold(t.Label, self) || hasAgent(t.Agents, self) {
				continue
			}
			t := t
			l := actLine{r: ovRow{key: "tab:" + mc + ":" + t.ID, tab: &t, machine: mc}, g: agentGlyph(t.Status)}
			l.place = fmt.Sprintf("[%d]", t.Pos)
			if mc != "" {
				l.place = mc + " " + l.place
			}
			if len(t.Agents) > 0 {
				l.r.agent = t.Agents[len(t.Agents)-1]
			}
			k, hasKid := kidFor(kids, mc, t)
			var kp *nilsson.Kid
			if hasKid {
				seen[strings.ToLower(k.Name)] = true
				l.r.agent, kp = k.Name, &k
			}
			l.refs, l.title = labelTitle(t.Label, kp)
			if hasKid {
				l.long = clean1(k.Title)
			}
			l.pr = tabPR(ps, t.Label, kp)
			if !hasKid && len(t.Agents) == 0 {
				l.r.agent = m.parkedIn(mc, t)
			}
			var stale string
			aside, isAside := m.parked(mc, l.r.agent)
			switch {
			case hasKid && (k.State == "gone" || k.State == "done"):
				stale, l.own, l.kidPR = "finished, close the tab", ownDone, k.PR
			// An open question is reported: a blocked tab, or a prompt in the user's.
			case isAside && t.Status != "blocked" && t.Asks != nilsson.PromptOpen && !(isWizardTab(t.Label) && t.Prompt == nilsson.PromptOpen):
				stale = "parked: " + clean1(aside.Reason)
			case isKid(t.Label) && len(t.Agents) == 0:
				stale, l.own = "agent gone", ownGone
			case owned[mc+"\x00"+t.ID] || d != nil && d.IsYours(t): // theirs on any machine
			case isWizardTab(t.Label) && t.Prompt == nilsson.PromptNone && t.Status == "working": // between two of the user's steps
			case isWizardTab(t.Label) && t.Prompt != nilsson.PromptNone || t.Status == "blocked" || t.Asks == nilsson.PromptOpen:
				stale, l.own = "waits on you, not in Waiting on you", ownWait
			case hasKid && t.Status != "working" && (parked[k.Issue] || parked[firstNum(l.refs)]):
			case isWizardTab(t.Label) && t.Status != "working" && len(t.Agents) > 0 && parked[labelIssue(t.Label)]:
			case hasKid && t.Status != "working" && ps.read && !ps.isOpen(l.pr) && len(m.heldPRs(ps, mc, k.Name)) == 0:
				stale, l.own = "idle, not in Waiting on you", ownIdle
			case !hasKid && isWizardTab(t.Label) && len(t.Agents) > 0:
				stale, l.own = "idle, not in Waiting on you", ownIdle
			case !hasKid:
				stale, l.own, l.g = "unaccounted: no owner", ownNone, glyph{"!", errSt}
			}
			l.kid, l.done, l.stale = hasKid, t.Status == "done" || stale == "finished, close the tab", stale
			l.detail = joinNote(stale, kidDetail(kp, l.title))
			l.snap = fmt.Sprintf("[%d] %s", t.Pos, t.Label)
			if mc != "" {
				l.snap = mc + " " + l.snap
			}
			if t.Status != "" {
				l.snap += " · " + t.Status
			}
			if hasKid {
				l.snap += " · " + kidLine(k)
				l.note = kidNote(k)
			}
			if stale != "" {
				l.snap += " · " + stale
			}
			out = append(out, l)
		}
	}
	for _, k := range kids {
		if seen[strings.ToLower(k.Name)] {
			continue
		}
		k := k
		l := actLine{r: ovRow{key: "kid:" + k.Name, agent: k.Name, machine: k.Machine}, g: agentGlyph("unknown"), place: "no tab"}
		if k.Machine != "" {
			l.place += " on " + k.Machine
		}
		l.refs, l.title = labelTitle("", &k)
		l.long = clean1(k.Title)
		l.pr = tabPR(ps, "", &k)
		l.done = k.State == "gone" || k.State == "done"
		l.detail = joinNote(k.Name, kidDetail(&k, l.title))
		l.snap = k.Name + " (" + l.place + ") · " + kidLine(k)
		l.note = kidNote(k)
		if p, ok := m.parked(k.Machine, k.Name); ok {
			why := "parked: " + clean1(p.Reason)
			l.detail, l.snap = joinNote(why, l.detail), l.snap+" · "+why
		}
		out = append(out, l)
	}
	sort.SliceStable(out, func(i, j int) bool { return !out[i].done && out[j].done })
	for i := range out {
		out[i].prText, out[i].prSt = ps.cell(out[i].pr)
		if p, ok := ps.open(out[i].pr); ok {
			out[i].r.pr, out[i].r.queued = p.Number, ps.queued[p.Number]
		}
	}
	return out
}

// kidFor is the session in tab t on machine mc: the one an agent of t names,
// else the one whose recorded tab is t: by its herdr id, else its label, else
// an agent in it.
func kidFor(kids []nilsson.Kid, mc string, t nilsson.Tab) (nilsson.Kid, bool) {
	for _, a := range t.Agents {
		for _, k := range kids {
			if strings.EqualFold(k.Name, a) {
				return k, true
			}
		}
	}
	for _, is := range []func(string) bool{
		func(tab string) bool { return tab == t.ID },
		func(tab string) bool { return strings.EqualFold(tab, t.Label) },
		func(tab string) bool { return hasAgent(t.Agents, tab) },
	} {
		for _, k := range kids {
			if k.Tab != "" && k.Machine == mc && is(k.Tab) {
				return k, true
			}
		}
	}
	return nilsson.Kid{}, false
}

func hasAgent(agents []string, name string) bool {
	for _, a := range agents {
		if strings.EqualFold(a, name) {
			return true
		}
	}
	return false
}

// labelIssue is the first ticket anywhere in a tab's label; 0 with none.
func labelIssue(label string) int {
	n, _ := strconv.Atoi(strings.TrimPrefix(ticketRef.FindString(label), "#"))
	return n
}

// labelTitle is a tab's ticket refs and short title: a label that leads with
// #n gives both; else the kid's #issue and the first 3 words of its title;
// else the label.
func labelTitle(label string, k *nilsson.Kid) (refs, title string) {
	refs, rest, _ := splitRefs(label)
	if refs != "" && rest != "" {
		return refs, rest
	}
	if k == nil {
		return "", clean1(label)
	}
	if k.Issue != 0 {
		refs = "#" + strconv.Itoa(k.Issue)
	}
	title = shortTitle(k.Title)
	if title == "" {
		title = clean1(label)
		if title == "" {
			title = k.Name
		}
	}
	return refs, title
}

// shortTitle is the first 3 words of a title, as the dispatcher labels a tab.
func shortTitle(s string) string {
	w := strings.Fields(clean1(s))
	if len(w) > 3 {
		w = w[:3]
	}
	return strings.TrimRight(strings.Join(w, " "), ":,;.-–")
}

// kidDetail is what the short title leaves out of a kid's description.
func kidDetail(k *nilsson.Kid, title string) string {
	desc := clean1(kidDesc(k))
	if desc == title || desc == "#"+strconv.Itoa(kidIssue(k)) {
		return ""
	}
	return desc
}

func kidIssue(k *nilsson.Kid) int {
	if k == nil {
		return 0
	}
	return k.Issue
}

// tabPR is the PR a tab works on: its kid's pr, the open PR from its kid's
// branch, one naming its kid's or label's issue, else a PR the label names.
func tabPR(ps *prSet, label string, k *nilsson.Kid) int {
	if k != nil {
		if k.PR != 0 {
			return k.PR
		}
		if n := ps.forBranch(k.Branch); n != 0 {
			return n
		}
		if n := ps.forIssue(k.Issue); n != 0 {
			return n
		}
	}
	for _, m := range anyRef.FindAllStringSubmatch(label, -1) {
		n, _ := strconv.Atoi(m[1])
		if _, ok := ps.open(n); ok {
			return n
		}
		if p := ps.forIssue(n); p != 0 {
			return p
		}
	}
	return 0
}

// activityRows adds the snapshot's Current activity: a line per tab and
// tab-less session with its state, label, kid line and note.
func (m *Model) activityRows(b *ovBuilder, lines []actLine) {
	b.head("Current activity")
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
	for _, l := range lines {
		b.iconItem(l.r, l.g, l.snap, l.note)
	}
	if len(lines) == 0 && len(m.ov.herdrErr) == 0 {
		b.line("tabs-none", "no herdr workspace for this repo", dim)
	}
}

// refsTail is a title's trailing parenthesised refs ("(#2803)"), "" without.
func refsTail(s string) string {
	return s[refsStart(s):]
}

// layoutActivity adds the lines in aligned columns under a heading naming
// the PR and tab columns. A title too long for its column is cut.
func layoutActivity(b *ovBuilder, headRow int, lines []actLine) {
	avail := max(4, b.w-2)
	for i := range lines {
		if lines[i].g.mark == "" {
			lines[i].g.mark = " "
		}
	}
	left := func(l actLine) string { return l.g.mark + " " + strings.TrimSpace(l.refs+" "+l.title) }
	col, prW, placeW := 0, 0, 0
	for _, l := range lines {
		col = max(col, ansi.StringWidth(left(l)))
		prW = max(prW, ansi.StringWidth(l.prText))
		placeW = max(placeW, ansi.StringWidth(l.place))
	}
	col = min(col, avail/2)
	pad := func(s string, w int) string { return s + strings.Repeat(" ", max(0, w-ansi.StringWidth(s))) }
	if len(lines) > 0 {
		h := &b.rows[headRow].lines[0]
		*h = ansi.Truncate(pad(*h, col)+"  "+dim.Render(pad("PR", prW))+"  "+dim.Render("tab"), avail+1, "…")
	}
	for _, l := range lines {
		refs, title := l.refs, l.title
		if w := ansi.StringWidth(left(l)); w > col {
			title = ansi.Truncate(title, max(1, ansi.StringWidth(title)-(w-col)), "…")
		}
		refSt, titleStyle, mark, prSt := titleSt, bold, l.g.st, l.prSt
		if l.done {
			refSt, titleStyle, mark = dim, dim, dim
			if l.g.mark == "!" {
				mark = l.g.st
			}
			prSt = dim
		}
		s := mark.Render(l.g.mark) + " "
		if refs != "" {
			s += refSt.Render(refs)
			if title != "" {
				s += " "
			}
		}
		s += titleStyle.Render(title)
		s += strings.Repeat(" ", max(0, col-ansi.StringWidth(l.g.mark+" "+strings.TrimSpace(refs+" "+title))))
		s += "  " + prSt.Render(pad(l.prText, prW)) + "  " + dim.Render(pad(l.place, placeW))
		if l.detail != "" {
			s += "  " + dim.Render(clean1(l.detail))
		}
		l.r.sel = true
		l.r.lines = []string{ansi.Truncate(s, avail+1, "…")}
		b.rows = append(b.rows, l.r)
	}
}
