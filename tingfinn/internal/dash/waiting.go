package dash

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// What waits on the user: herr-nilsson's items in his order, then what
// tingfinn finds itself, then those not ready: with no live tab, or with
// nothing open for the user in it. The screen marks each on the Priority board,
// the snapshot lists them under Waiting on you.

// waitMark marks a thing that waits on the user; notReadyMark stands in for it
// under the snapshot's Upcoming on one that is not ready.
const (
	waitMark     = "▶"
	notReadyMark = "○"
)

// withYou starts the priority board's hint for an issue a ready item is about.
const withYou = "with you: "

var greySt = lipgloss.NewStyle().Foreground(lipgloss.Color("8"))

// urgency reads a waiting row's urgency: its name, mark and meaning. A missing
// or unknown value has none, so it never reads as red.
func urgency(w nilsson.Waiting) (name string, mark glyph, means string) {
	switch strings.ToLower(strings.TrimSpace(w.Urgency)) {
	case "red":
		return "red", glyph{waitMark, errSt}, "holds up the release or other running work now"
	case "yellow":
		return "yellow", glyph{waitMark, warnSt}, "holds up something, not urgent"
	case "grey", "gray":
		return "grey", glyph{waitMark, greySt}, "holds up nothing"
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
			byID := w.TabID != "" && k.Tab == w.TabID && k.Machine == w.Machine
			if k.Issue != 0 && (byID || slices.ContainsFunc([]string{w.Tab, w.Label}, func(tab string) bool {
				return tab != "" && (strings.EqualFold(k.Tab, tab) || strings.EqualFold(k.Name, tab))
			})) {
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

// ticketRef finds a ticket number anywhere in a tab's name.
var ticketRef = regexp.MustCompile(`#\d+`)

// notReady is why the user cannot act on w now: it names no tab, its tab does
// not exist, or nothing in it asks them anything. "" when they can, or when
// herdr could not tell. herr-nilsson's own tab never is: a question for the user
// opens in the tab of the session that owns the work.
func (m *Model) notReady(w nilsson.Waiting) string {
	why, _ := m.readiness(w)
	return why
}

// readiness is notReady's reason, and whether herdr could tell at all.
func (m *Model) readiness(w nilsson.Waiting) (why string, known bool) {
	if w.Tab == "" {
		return "it names no tab", true
	}
	t, gone := m.waitTab(w)
	switch {
	case gone:
		return "its tab does not exist", true
	case t == nil:
		return "", false
	case strings.EqualFold(t.Label, m.nilssonAgent()) || hasAgent(t.Agents, m.nilssonAgent()):
		return "it is herr-nilsson's own tab: the question opens in the tab of the session that owns the work", true
	case t.Status == "blocked":
		return "", true
	case t.Prompt == nilsson.PromptNone:
		return "no question or prompt is open in its tab", true
	}
	return "", t.Prompt == nilsson.PromptOpen
}

// waitPlace is where a waiting row is acted on: "[2] kid-a", with the
// workspace's number ("ws2 [1] docs") outside the repo's, after its machine,
// then its issue's number when the tab's name has no ticket.
func waitPlace(w nilsson.Waiting, t *nilsson.Tab, gone bool, issue int) string {
	place := w.Tab
	switch {
	case t != nil:
		place = fmt.Sprintf("[%d] %s", t.Pos, t.Label)
		if t.Workspace != "" {
			n, _, _ := strings.Cut(strings.TrimPrefix(t.Workspace, "["), "]")
			place = "ws" + n + " " + place
		}
	case place == "":
		place = "no tab"
	case gone:
		place = "no live tab: " + place
	}
	if w.Machine != "" {
		place = w.Machine + " " + place
	}
	if issue != 0 && !ticketRef.MatchString(place) {
		place += " #" + strconv.Itoa(issue)
	}
	return clean1(place)
}

// waitItem is one thing that waits on the user.
type waitItem struct {
	r             ovRow
	action, place string
	tab           string // place without the issue's number, for the snapshot
	issue         int
	live          bool   // found by tingfinn, not on the decisions file
	why           string // why it is not ready; "" = ready
}

// waitItems is the decisions file's ready items in its order, then what
// liveWaiting finds, then the items that are not ready; ready counts all but
// the last.
func (m *Model) waitItems(d *nilsson.Doc, ps *prSet) (items []waitItem, ready int) {
	var waiting []nilsson.Waiting
	if d != nil {
		waiting = d.Waiting
	}
	item := func(key string, w nilsson.Waiting, t *nilsson.Tab, gone bool) waitItem {
		n := waitIssue(d, ps, w)
		if strings.HasPrefix(key, "live-wait:") {
			w.Since = m.waitSince(w, liveKey(w.Machine, t))
		} else {
			w.Since = m.waitSince(w, pingKey(w))
		}
		return waitItem{r: ovRow{key: key, sel: true, tab: t, machine: w.Machine, wait: &w},
			action: waitAction(w), place: waitPlace(w, t, gone, n), tab: waitPlace(w, t, gone, 0), issue: n}
	}
	var unready []waitItem
	for _, w := range waiting {
		t, gone := m.waitTab(w)
		it := item(fmt.Sprintf("wait:%s:%s:%s", w.Machine, w.Tab, w.Text()), w, t, gone)
		if it.why = m.notReady(w); it.why != "" {
			unready = append(unready, it)
			continue
		}
		items = append(items, it)
	}
	for _, lw := range m.liveWaiting(waiting) {
		it := item("live-wait:"+lw.wait.Machine+":"+lw.tab.ID, lw.wait, lw.tab, false)
		it.live = true
		items = append(items, it)
	}
	return append(items, unready...), len(items)
}

// waitingRows adds the snapshot's Waiting on you: each item in full on its line.
func (m *Model) waitingRows(b *ovBuilder, d *nilsson.Doc, ps *prSet) {
	items, ready := m.waitItems(d, ps)
	if d == nil && len(items) == 0 {
		return
	}
	b.head("Waiting on you")
	if ready == 0 {
		b.line("wait-none", "nothing waits on you", okSt)
	}
	for i, it := range items {
		it.r.lines = []string{waitSnapshot(it, i+1)}
		b.rows = append(b.rows, it.r)
	}
}

// waitSnapshot is a waiting row in full on one line, for herr-nilsson; rank is
// its place among the ready ones.
func waitSnapshot(l waitItem, rank int) string {
	w := l.r.wait
	u, _, _ := urgency(*w)
	if u == "" {
		u = "not set"
	}
	s := fmt.Sprintf("%d. %s", rank, l.action)
	parts := []string{"urgency " + u, "tab " + l.tab}
	switch {
	case l.why != "":
		s, parts = "– "+l.action, append([]string{"NOT READY: " + l.why}, parts...)
	case l.live:
		s, parts = "– "+l.action, []string{"unranked: live from herdr, not on the decisions file yet", "tab " + l.tab}
	}
	if l.issue != 0 {
		parts = append(parts, "task #"+strconv.Itoa(l.issue))
	} else if w.PR != 0 {
		parts = append(parts, "task PR #"+strconv.Itoa(w.PR))
	}
	if u := strings.TrimSpace(clean1(w.Unblocks)); u != "" {
		parts = append(parts, "unblocks "+u)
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

// waitDetail is a waiting row's every field, uncut, for the full-text box.
func (m *Model) waitDetail(r ovRow) [][2]string {
	w := *r.wait
	// A line keeps its session's tab when the item has none live: not the item's.
	t, gone := m.waitTab(w)
	if t != nil && r.tab != nil {
		t = r.tab
	}
	// A board line's own full text follows, its task first.
	onIssue := r.full != nil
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
	add("not ready", m.notReady(w))
	place := waitPlace(w, t, gone, 0)
	if t != nil && t.Workspace != "" {
		place += " (workspace " + t.Workspace + ")"
	}
	add("tab", place)
	// The line's text starts with its task: a spec's line names its ticket here.
	if n := waitIssue(m.ov.doc, m.prSet(), w); n != 0 && (!onIssue || n != r.issue) {
		task := "#" + strconv.Itoa(n)
		for _, i := range m.ov.board {
			if i.Number == n {
				task += " " + i.Title
			}
		}
		label := "task"
		if onIssue {
			label = "ticket"
		}
		add(label, task)
	}
	if w.PR != 0 {
		add("PR", "#"+strconv.Itoa(w.PR))
	}
	add("unblocks", w.Unblocks)
	add("waited", relTime(w.Since))
	add("from mail", w.Mail)
	return append(out, r.full...)
}

// waitModal shows one waiting item or board line in full; up and down scroll
// it, any other key closes it.
type waitModal struct {
	title string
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
	return titleSt.Render(w.title) + "\n\n" + strings.Join(body, "\n") + "\n\n" + dim.Render(ansi.Truncate(foot, width, "…"))
}
