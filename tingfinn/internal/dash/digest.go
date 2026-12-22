package dash

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

// The digest is the regular overview for herr-nilsson, written by code: what of
// the board's items (sessions, plan, upcoming, waiting) moved since the last
// one, what did not, and what each waits on. Moving is a change code can see;
// being busy is not. None is sent when nothing moved and nothing is stuck.

const (
	digestEvery = 30 * time.Minute
	// busyMax is how long a session may be at work with no commit or PR change
	// before its item did not move.
	busyMax = time.Hour
	// An item that stays stuck is told in full each time its standstill
	// doubled, at the latest standMax after the last time.
	standMax = 4 * time.Hour
	// standSlack is how much sooner still counts: digests are not on the second.
	standSlack = 5 * time.Minute

	digestMax   = 3500 // characters of lines, the fixed ones not counted
	digestTitle = 60
	digestWhy   = 160
)

// digest is what the next digest compares against, kept in the watch file.
type digest struct {
	At    time.Time        `json:"at"`    // the last one, or when it was found needless
	Items map[string]*item `json:"items"` // by itemKey
}

// item is one piece of the board's work, whichever sections list it.
type item struct {
	Name  string    `json:"name"`
	Ref   string    `json:"ref"` // its name in a list
	Now   itemState `json:"now"`
	Was   itemState `json:"was"`   // in the last digest that said it moved
	Since time.Time `json:"since"` // when it last changed
	Told  time.Time `json:"told"`  // when it was last told as not moving

	why   string // what it waits on, else why it does not move
	stuck bool   // nothing recorded it waits on
	alert string // what the watch mails about it by itself
}

// atWork is why of a session at work.
const atWork = "at work"

// itemState is what of an item counts as moving when it changes.
type itemState struct {
	List    string `json:"list,omitempty"` // "plan" or "upcoming"
	Session bool   `json:"session,omitempty"`
	Asks    string `json:"asks,omitempty"` // its Waiting on you row
	Waits   string `json:"waits,omitempty"`
	Head    string `json:"head,omitempty"`
	PR      string `json:"pr,omitempty"` // prMark; "" = not read
	PRNo    int    `json:"pr_no,omitempty"`
	PRCell  string `json:"pr_cell,omitempty"`
}

func (s itemState) onBoard() bool { return s.List != "" || s.Session || s.Asks != "" }

// changes says what moved from was to s; "" = nothing.
func (s itemState) changes(was itemState) string {
	switch {
	case s == was:
		return ""
	case !s.onBoard() && was.Asks != "":
		return "answered or dropped"
	case !s.onBoard():
		return "off the board"
	}
	var out []string
	add := func(format string, args ...any) { out = append(out, fmt.Sprintf(format, args...)) }
	fresh := !was.onBoard()
	switch {
	case s.Session && !was.Session:
		add("session started")
	case !s.Session && was.Session:
		add("session ended")
	case fresh && s.List != "":
		add("new on %s", s.List)
	case s.List != was.List && s.List != "" && !s.Session:
		add("now on %s", s.List)
	}
	switch {
	case s.Asks == was.Asks:
	case s.Asks == "":
		add("answered or dropped")
	default:
		add("now with the user: %s", s.Asks)
	}
	if !fresh && s.Session == was.Session && s.List == was.List && s.Waits != was.Waits {
		if s.Waits == "" {
			add("no longer waits on %s", was.Waits)
		} else {
			add("now waits on %s", s.Waits)
		}
	}
	if s.Head != was.Head && was.Head != "" {
		add("new commits")
	}
	switch {
	case s.PR == was.PR || was.PR == "" && !fresh:
	case s.PRNo == 0 && was.PRNo != 0:
		add("PR #%d no longer open", was.PRNo)
	case s.PRNo != was.PRNo && !fresh:
		add("PR #%d opened", s.PRNo)
	case s.PRNo != 0 && s.PRCell == was.PRCell:
		add("PR #%d changed", s.PRNo)
	case s.PRNo != 0 && !fresh:
		add("PR #%d now %s", s.PRNo, s.PRCell)
	}
	return strings.Join(out, ", ")
}

// digest follows the board's items and, every digestEvery, returns the mail
// about them, when there is something to say and herr-nilsson runs.
func (m *Model) digest(d *nilsson.Doc, ps *prSet) tea.Cmd {
	w, now := &m.watch, m.now()
	if !ps.read && m.ov.prsErr == "" {
		return nil // still loading
	}
	first := w.digest == nil
	if first {
		w.digest = &digest{At: now}
	}
	g := w.digest
	if g.Items == nil {
		g.Items = map[string]*item{}
	}
	g.follow(m.items(d, ps), now)
	if first {
		for _, it := range g.Items {
			it.Was = it.Now
		}
		return nil
	}
	if now.Sub(g.At) < digestEvery || !w.failed.IsZero() && now.Sub(w.failed) < mailRetry || !m.nilssonRuns() {
		return nil
	}

	was, items := g.At, map[string]item{}
	for key, it := range g.Items {
		items[key] = *it
	}
	g.At = now
	text := g.write(was, now)
	if text == "" {
		return nil
	}
	_, tell := m.nilssonTeller()
	return func() tea.Msg {
		cx, cancel := ctx()
		defer cancel()
		err := tell(cx, text)
		if err == nil {
			return nil
		}
		return applyMsg(func(m *Model) tea.Cmd {
			w := &m.watch
			w.failed, w.digest.At = m.now(), was
			for key, old := range items {
				if it := w.digest.Items[key]; it != nil {
					it.Was, it.Told = old.Was, old.Told
				} else {
					w.digest.Items[key] = &old
				}
			}
			m.saveWatch()
			return func() tea.Msg { return statusMsg{err: err} }
		})
	}
}

// nilssonRuns reports whether herr-nilsson's session lives on this machine.
func (m *Model) nilssonRuns() bool {
	self := m.nilssonAgent()
	return slices.ContainsFunc(m.ov.tabs[""], func(t nilsson.Tab) bool { return hasAgent(t.Agents, self) }) ||
		slices.ContainsFunc(m.watch.round.Sessions, func(s sessions.Session) bool { return s.Machine == "" && strings.EqualFold(s.Name, self) })
}

// follow takes in the items as they are at now.
func (g *digest) follow(items map[string]*item, now time.Time) {
	for key, n := range items {
		it := g.Items[key]
		if it == nil {
			n.Since, g.Items[key] = now, n
			continue
		}
		// What cannot be read now stays as it was; what is read for the first time did not move.
		if n.Now.Session && it.Now.Session {
			if n.Now.Head == "" {
				n.Now.Head = it.Now.Head
			} else if it.Now.Head == "" {
				it.Now.Head = n.Now.Head
			}
		}
		if n.Now.PR == "" {
			n.Now.PR, n.Now.PRNo, n.Now.PRCell = it.Now.PR, it.Now.PRNo, it.Now.PRCell
		} else if it.Now.PR == "" {
			it.Now.PR, it.Now.PRNo, it.Now.PRCell = n.Now.PR, n.Now.PRNo, n.Now.PRCell
		}
		if it.Was.onBoard() && it.Was.PR == "" {
			it.Was.PR, it.Was.PRNo, it.Was.PRCell = it.Now.PR, it.Now.PRNo, it.Now.PRCell
		}
		if it.Was.Session && it.Was.Head == "" {
			it.Was.Head = it.Now.Head
		}
		if n.Now != it.Now {
			it.Since, it.Told = now, time.Time{}
		}
		it.Name, it.Ref, it.Now, it.why, it.stuck, it.alert = n.Name, n.Ref, n.Now, n.why, n.stuck, n.alert
	}
	for key, it := range g.Items {
		if items[key] == nil {
			if !it.Was.onBoard() { // came and went between two digests
				delete(g.Items, key)
				continue
			}
			it.Now, it.why, it.stuck, it.alert = itemState{}, "", false, ""
		}
		if it.why == atWork && now.Sub(it.Since)+standSlack >= busyMax {
			it.why, it.stuck = "at work, no commit or PR change", true
		}
	}
}

// due reports whether it, not moving, is told in full at now.
func (it *item) due(now time.Time) bool {
	if it.Told.IsZero() {
		return true
	}
	told := it.Told.Sub(it.Since)
	return now.Sub(it.Since)+standSlack >= min(2*told, told+standMax)
}

// write is the digest at now, the one before it at last; "" when there is
// nothing to tell. What it says moved is compared against from here on, and
// what did not is noted as told; what did not fit comes next time.
func (g *digest) write(last, now time.Time) string {
	keys := slices.SortedFunc(maps.Keys(g.Items), func(a, b string) int {
		x, y := g.Items[a], g.Items[b]
		if c := x.Told.Compare(y.Told); c != 0 { // never told first
			return c
		}
		if c := x.Since.Compare(y.Since); c != 0 {
			return c
		}
		if c := len(a) - len(b); c != 0 { // #9 before #10
			return c
		}
		return strings.Compare(a, b)
	})
	var moved, stuck, waits, mailed, standing []string
	room, out := digestMax, 0
	fit := func(list *[]string, line string) bool {
		n := len([]rune(line)) + 1
		if n > room {
			out++
			return false
		}
		room -= n
		*list = append(*list, line)
		return true
	}
	var movers, rest []string
	due := false
	for _, key := range keys {
		it := g.Items[key]
		if it.Now.changes(it.Was) != "" {
			movers = append(movers, key)
			continue
		}
		it.Was = it.Now
		rest = append(rest, key)
		due = due || it.stuck && it.alert == "" && it.due(now)
	}
	if len(movers) == 0 && !due {
		return ""
	}
	// The stuck ones get their room first.
	for _, key := range rest {
		it := g.Items[key]
		stood := stoodFor(now.Sub(it.Since))
		switch {
		case it.alert != "":
			fit(&mailed, fmt.Sprintf("%s (%s, %s)", it.Ref, stood, it.alert))
		case it.stuck && it.due(now):
			if fit(&stuck, fmt.Sprintf("- %s (%s): %s", it.Name, stood, it.why)) {
				it.Told = now
			}
		case it.stuck:
			fit(&standing, fmt.Sprintf("%s (%s)", it.Ref, stood))
		}
	}
	for _, key := range movers {
		it := g.Items[key]
		change := it.Now.changes(it.Was)
		line := "- " + it.Name + ": " + change
		if it.why != "" && !strings.Contains(change, strings.TrimPrefix(it.why, "the user: ")) {
			line += " (" + it.why + ")"
		}
		if !fit(&moved, line) {
			continue
		}
		if !it.Now.onBoard() {
			delete(g.Items, key)
			continue
		}
		it.Was = it.Now
	}
	for _, key := range rest {
		if it := g.Items[key]; it.alert == "" && !it.stuck {
			fit(&waits, "- "+it.Name+": "+it.why)
		}
	}

	lines := []string{"from tingfinn: digest since " + clockTime(last)}
	section := func(head string, list []string) {
		if len(list) > 0 {
			lines = append(append(lines, head), list...)
		}
	}
	section("Moved:", moved)
	section("Did not move; act, or record what it waits on:", stuck)
	if len(standing) > 0 {
		lines = append(lines, "Still standing, told before: "+strings.Join(standing, ", "))
	}
	if len(mailed) > 0 {
		lines = append(lines, "Mailed separately: "+strings.Join(mailed, ", "))
	}
	section("At work or waiting:", waits)
	if out > 0 {
		lines = append(lines, fmt.Sprintf("%d more left out", out))
	}
	return strings.Join(lines, "\n")
}

// stoodFor is how long an item stood still, "45m" or in whole hours "3h".
func stoodFor(d time.Duration) string {
	if d < time.Hour {
		return fmt.Sprintf("%dm", mins(d))
	}
	return fmt.Sprintf("%dh", int(d/time.Hour))
}

// items is the board's work now: a session, plan step, upcoming item and
// Waiting on you row of one issue are one item.
func (m *Model) items(d *nilsson.Doc, ps *prSet) map[string]*item {
	out := map[string]*item{}
	at := func(issue int, other, refs, title string) *item {
		ref, key := "", other
		if issue != 0 {
			ref = "#" + strconv.Itoa(issue)
			key = ref
		} else if other == "" {
			key = "text\x00" + title
		} else if refs == other {
			ref = other
		}
		it := out[key]
		if it == nil {
			name := title
			if ref != "" {
				name = ref + " " + title
			}
			it = &item{Name: sanitized(clean1(name), digestTitle), Ref: ref, stuck: true}
			if ref == "" {
				it.Ref = sanitized(clean1(title), digestTitle/2)
			}
			out[key] = it
		}
		return it
	}
	setPR := func(it *item, n int) {
		if !ps.read || it.Now.PR != "" {
			return
		}
		it.Now.PR = "none"
		if p, ok := ps.open(n); ok {
			state, _ := prCellState(p, ps.queued[n])
			it.Now.PR, it.Now.PRNo, it.Now.PRCell = prMark(ps, n), n, state
		}
	}
	pulls := map[int]pullLine{}
	for _, l := range m.pullLines() {
		pulls[l.p.Number] = l
	}

	for _, k := range d.Kids {
		if finished(k) || k.Role == "spec" || k.Role == "ask" { // those are with the user
			continue
		}
		title := clean1(k.Title)
		if title == "" {
			title = k.Name
		}
		other := "session\x00" + k.Name
		refs := ""
		if g := otherKid.FindStringSubmatch(k.Name); k.Repo != "" && g != nil {
			other = k.Repo + "#" + g[1]
			refs = other
		}
		it := at(k.Issue, other, refs, title)
		it.Now.Session = true
		s, seen := m.kidSession(k)
		it.Now.Head = s.Head
		pr := 0
		if k.Repo == "" {
			s.Kid = &k
			if s.Branch == "" {
				s.Branch = k.Branch
			}
			pr = sessionPR(ps, s)
			setPR(it, pr)
		}
		it.why, it.stuck = m.sessionWaits(k, s, seen, pulls[pr])
		it.alert = m.sessionAlert(k, s)
	}

	holds, holdsErr := nilsson.LoadSpecHolds(nilsson.OrdersPath(m.ov.decisions))
	paused := m.paused()
	for i, p := range d.Plan {
		n, other, refs := boardIssue(p), "", ""
		root := planRoot(i, p, n)
		if ms := planRef.FindAllStringSubmatch(clean1(p.Item), -1); n == 0 && ms != nil {
			last := ms[len(ms)-1]
			other = strings.TrimPrefix(last[2], " in ") + "#" + last[1]
			refs = other
		}
		it := at(n, other, refs, root.title)
		it.Now.List = "plan"
		if n != 0 {
			setPR(it, issuePR(d, ps, n))
		}
		if it.Now.Session {
			continue
		}
		it.why, it.stuck = m.planWaits(n, other, holds, holdsErr, paused)
		if hold, ok := holds[n]; ok && n != 0 {
			it.Now.Waits = sanitized(hold, digestWhy)
		}
	}
	for i, u := range d.Upcoming {
		_, _, n := splitRefs(u.What)
		if u.Issue != 0 {
			n = u.Issue
		}
		it := at(n, "", "", (*ovBuilder)(nil).upItem(u, i, n, "").title)
		it.Now.List = "upcoming"
		if n != 0 {
			setPR(it, issuePR(d, ps, n))
		}
		note := sanitized(upcomingNote(u), digestWhy)
		if !it.Now.Session {
			it.Now.Waits = note
		}
		// A recorded wait is good for its session and the tickets it covers too.
		for _, n := range append([]int{n}, u.Also...) {
			if o := out["#"+strconv.Itoa(n)]; o != nil && o != it && note != "" {
				o.why, o.stuck = note, false
			}
		}
		over := m.waitOver(u)
		switch {
		case over && !it.Now.Session:
			it.why, it.stuck = note+", which is closed: its wait is over", true
		case note != "":
			it.why, it.stuck = note, false
		case !it.Now.Session:
			it.why, it.stuck = "nothing recorded it waits on", true
		}
	}
	for _, w := range d.Waiting {
		n := waitIssue(d, ps, w)
		other := ""
		if n == 0 {
			other = "wait\x00" + w.Machine + "\x00" + w.Tab + "\x00" + w.Text()
		}
		action := sanitized(waitAction(w), digestWhy)
		it := at(n, other, "", action)
		if it.Now.Asks != "" {
			action = it.Now.Asks + "; " + action
		}
		it.Now.Asks, it.why, it.stuck = action, "the user: "+action, false
		if n != 0 {
			setPR(it, issuePR(d, ps, n))
		}
		key := "wait\x00" + w.Machine + "\x00" + w.Tab + "\x00" + w.Text()
		if m.raised(key) || m.raised("gone\x00"+key) {
			it.alert = "not ready for the user"
		}
	}
	for _, it := range out {
		it.why = sanitized(it.why, digestWhy)
	}
	return out
}

// waitOver reports whether all u waits on is merges of issues the board shows closed.
func (m *Model) waitOver(u nilsson.Upcoming) bool {
	return u.Gate == "" && u.WaitsFor == "" && len(u.After) > 0 && m.ov.boardErr == "" &&
		!slices.ContainsFunc(u.After, func(a nilsson.After) bool {
			return a.On == "apply" || !slices.ContainsFunc(m.ov.board, func(i forge.Issue) bool { return i.Number == a.Issue && !i.Open })
		})
}

// otherKid is the session of another repo's issue, as the dispatcher names it.
var otherKid = regexp.MustCompile(`^spec(\d+)-.+-owner$`)

// kidSession is k's session as last read. seen is false when its machine could
// not be read; a session with no pane is not running.
func (m *Model) kidSession(k nilsson.Kid) (s sessions.Session, seen bool) {
	w := &m.watch
	for _, s := range w.round.Sessions {
		if s.Kid != nil && strings.EqualFold(s.Kid.Name, k.Name) || strings.EqualFold(s.Name, k.Name) {
			return s, true
		}
	}
	if unseen(w.round, k.Machine) {
		return s, false
	}
	for key := range w.sessions { // kept while its machine is not read
		if mc := sessionMachine(key); unseen(w.round, mc) && strings.EqualFold(key, mc+"/"+k.Name) {
			return s, false
		}
	}
	return s, true
}

// sessionWaits is what k waits on, else why it does not move. pull is its PR.
func (m *Model) sessionWaits(k nilsson.Kid, s sessions.Session, seen bool, pull pullLine) (why string, stuck bool) {
	w := &m.watch
	if n := pull.p.Number; n != 0 {
		waits := herrNilssonsView.Replace(pull.waits)
		forUser := waits != pull.waits
		byItself := pull.stage == stMerging || pull.stage == stQueued || pull.stage == stCI || pull.stage == stHeld
		// A noted wait comes first: the PR was not queued, so it does not wait on the user's yes yet.
		if after := m.prSet().noted[n]; after != "" {
			return fmt.Sprintf("PR #%d: waits for its turn, %s", n, after), false
		}
		if forUser || byItself && !pull.warn {
			return fmt.Sprintf("PR #%d: %s", n, waits), false
		}
		if s.Log.Gate == "held" && s.Log.GatePR == n {
			return fmt.Sprintf("PR #%d: the ready gate held it", n), false
		}
	}
	o := w.sessions[s.Key()]
	pr := "no PR open"
	switch {
	case pull.p.Number != 0:
		pr = fmt.Sprintf("PR #%d: %s", pull.p.Number, herrNilssonsView.Replace(pull.waits))
	case k.Repo != "":
		pr = "its PR in " + k.Repo + " is not known here"
	case !m.prSet().read:
		pr = "its PR is not known: the PRs could not be read"
	}
	switch {
	case slices.ContainsFunc(m.ov.doc.Yours, func(y string) bool { return s.Tab != "" && strings.EqualFold(y, s.Tab) }):
		return "the user: it is their own tab", false
	case !seen:
		return "not known: its session could not be read", true
	case s.Pane == "":
		return "its session is not running, " + pr, true
	case o != nil && s.Log.Error != "" && s.Status != "working" && o.Limit != nil && o.Limit.ErrorAt.Equal(s.Log.ErrorAt) && o.Limit.At.IsZero():
		return "its usage limit to reset at " + clockTime(o.Limit.Reset), false
	case s.Log.Decide != "" && s.Status != "working":
		return "your answer to " + strconv.Quote(s.Log.Decide), true
	case s.Status == "working" || s.Log.OwnWork(m.now()):
		return atWork, false // for busyMax (follow)
	case s.Status == "blocked":
		return "something open for the user in its tab", true
	}
	return "idle, " + pr, true
}

// herrNilssonsView words what the board tells the user for herr-nilsson.
var herrNilssonsView = strings.NewReplacer("you to verify", "the user to verify", "your yes", "the user's yes")

// raised reports whether the watch mails about the problem key by itself.
func (m *Model) raised(key string) bool {
	p := m.watch.problems[key]
	return p != nil && p.Text != ""
}

// sessionAlert is the kind of a problem the watch mails about k's session or
// its tab by itself; "" when there is none.
func (m *Model) sessionAlert(k nilsson.Kid, s sessions.Session) string {
	for _, kind := range sessionKinds {
		if s.Pane != "" && m.raised(sessionProblem(kind, s.Key())) {
			return kind
		}
	}
	for own, name := range map[tabOwn]string{ownIdle: "idle", ownGone: "agent gone", ownWait: "waits on the user"} {
		for mc, tabs := range m.ov.tabs {
			for _, t := range tabs {
				if !m.raised(tabKey("tab:"+mc+":"+t.ID, own)) {
					continue
				}
				if f, ok := kidFor([]nilsson.Kid{k}, mc, t); ok && f.Name == k.Name || strings.EqualFold(t.Label, k.Name) {
					return name
				}
			}
		}
	}
	return ""
}

// planWaits is what plan step n (0: another repo's, or none) waits on before
// the dispatcher starts it. Its open blockers come with the priority board.
func (m *Model) planWaits(n int, other string, holds map[int]string, holdsErr error, paused bool) (why string, stuck bool) {
	hold, held := holds[n]
	var priority, known bool
	var blockers []string
	for _, i := range m.ov.board {
		if i.Number == n && n != 0 && m.ov.boardErr == "" {
			if !i.Open {
				return "its issue is closed: drop it from plan", true
			}
			blockers = i.Blockers
		}
	}
	if n != 0 {
		priority, known = m.hasPriority(n)
	}
	switch {
	case n == 0 && other == "":
		return "it names no issue, so the dispatcher cannot start it", true
	case paused:
		return "a pause in the standing orders", false
	case held && n != 0:
		return "held: " + hold, false
	case known && !priority:
		return "no Priority: the dispatcher does not start it", true
	case len(blockers) > 0:
		return "waits on " + strings.Join(blockers, ", "), false
	case m.ov.capHold:
		return "capacity: " + m.ov.capLine, false
	case n == 0:
		repo, _, _ := strings.Cut(other, "#")
		return "not known: it is in " + repo, true
	case holdsErr != nil:
		return "not known: the standing orders could not be read", true
	}
	return "not known: no pause, hold or capacity limit; an open blocker or a failed start is in the dispatcher's log", true
}

// hasPriority reports whether issue n or its parent has a Priority, as the
// dispatcher asks it; known is false when the board cannot tell, as in a repo
// without the field.
func (m *Model) hasPriority(n int) (has, known bool) {
	if m.ov.boardErr != "" {
		return false, false
	}
	var parent int
	var found, used bool
	prio := map[int]string{}
	for _, i := range m.ov.board {
		prio[i.Number] = i.Priority
		used = used || i.PriorityField || i.Priority != ""
		if i.Number == n {
			found, parent = true, i.Parent
		}
	}
	up, upFound := prio[parent]
	if prio[n] != "" || up != "" {
		return true, true
	}
	return false, found && used && (parent == 0 || upFound)
}
