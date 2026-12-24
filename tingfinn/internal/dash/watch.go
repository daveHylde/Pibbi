package dash

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

// tabGrace is how long a done session's tab stays open before herr-nilsson
// hears of it: time for the session to close its own tab.
const tabGrace = 2 * time.Minute

// ownerGrace is how long a tab stays unaccounted before herr-nilsson hears of
// it: longer than a round of dispatch.sh (its --interval, 5 minutes), which
// records a grill session just started.
const ownerGrace = 7 * time.Minute

// idleGrace is how long a session sits idle with none of its PRs open, its issue on
// neither Waiting nor Upcoming, before herr-nilsson hears of it: a session waiting on CI or a reply idles a while.
const idleGrace = 10 * time.Minute

// draftStale is how long a draft PR may stand still before herr-nilsson hears
// of it, to have it landed or closed: a day, and again for each further one.
const draftStale = 24 * time.Hour

// stallAfter is how long ready work may go with no session working before the
// board raises `incident: stalled`.
const stallAfter = 10 * time.Minute

// watchEvery is how often every session's log is read.
const watchEvery = time.Minute

// watch is the org's live state as the board knows it: tingfinn owns it and
// mails herr-nilsson each problem until it is gone, so herr-nilsson never polls
// or diffs tabs itself. Its problems and sessions are kept in the watch file (ledger.go).
type watch struct {
	problems map[string]*problem // nil until read
	sessions map[string]*watched // by session key
	noLogs   map[string]string
	// parkedTabs is the tab each parked session was last seen in (judgeParked).
	parkedTabs map[string]string
	saved      []byte // the watch file as last written
	stamp      string // and as last read, on a board that does not watch

	round   sessions.Round // the last look at every session
	readAt  time.Time      // when it began
	reading bool
	worked  time.Time // when a session last worked or nothing was ready; zero = not since the board started
	failed  time.Time // when a mail could not be sent; zero = the last one was

	judging string // the session key the judge is asked about now; "" = none

	digest *digest // nil until the first look at the board

	prs map[int]prLook // a done session's open tab's PR → its state, as last looked up
}

// prLook is a PR's state as looked up at a time: "" while the lookup runs,
// "unknown" when it failed; OPEN and unknown are looked up again after tabGrace
// (MERGED and CLOSED are final).
type prLook struct {
	state string
	at    time.Time
}

// watchCmd reads every session once a minute (sessions.Reader), then judges
// them and the board (judge). Only the board herr-nilsson starts watches
// (Watch), and only while it has read this machine's tabs.
func (m *Model) watchCmd() tea.Cmd {
	if !m.canWatch() {
		return nil
	}
	m.loadWatch()
	w, now := &m.watch, m.now()
	switch {
	case w.reading:
		return nil // judged once read
	case !w.readAt.IsZero() && now.Sub(w.readAt) < watchEvery:
		return m.judge()
	}
	w.reading, w.readAt = true, now
	read, repo, kids, prev := m.readSessions, m.docRepo(), slices.Clone(m.ov.doc.Kids), w.logs()
	return func() tea.Msg {
		cx, cancel := ctx()
		defer cancel()
		r := read(cx, repo, kids, prev)
		return applyMsg(func(m *Model) tea.Cmd {
			m.watch.reading = false
			m.observe(r, now)
			return m.judge()
		})
	}
}

func (m *Model) canWatch() bool {
	return m.Watch && m.ov.doc != nil && m.ov.tabs[""] != nil && m.ov.herdrErr[""] == ""
}

// judge finds what is wrong now and mails herr-nilsson, in one mail, each
// problem that is new or due again: a session's (judgeSessions), a tab that
// turned unaccounted, idle, gone, waiting outside Waiting on you or done and
// outstayed its grace, a Waiting on you item with nothing open for the user, and
// a stall, and tells each stale draft PR (judgeDrafts). It closes a done session's tab once its PR merged, and sends the digest (digest.go).
func (m *Model) judge() tea.Cmd {
	if !m.canWatch() {
		return nil
	}
	d, ps, w, now := m.ov.doc, m.prSet(), &m.watch, m.now()
	if w.prs == nil {
		w.prs = map[int]prLook{}
	}
	r := &round{w: w, now: now, seen: map[string]bool{}}
	var cmds []tea.Cmd
	limited := m.judgeSessions(r, d, ps, &cmds)
	working := m.judgeTabs(r, d, ps, &cmds)
	m.judgeWaiting(r, d)
	m.judgeUpcoming(r, d)
	m.judgeTmp(r)
	m.judgeParked(r, d)
	m.judgeDrafts(r, ps)

	ready, known := m.readyToStart()
	switch {
	case working || limited || known && ready == 0:
		w.worked = now
	case !known || m.paused():
		r.keep("stalled")
	default:
		p := r.begin("stalled")
		if p.Told == 0 && !w.worked.IsZero() {
			p.Since = w.worked
		}
		if idle := now.Sub(p.Since); idle >= stallAfter {
			r.raise("stalled", fmt.Sprintf("incident: stalled: %d items ready in the order, slots free, no session working for %d min", ready, mins(idle)))
		}
	}
	for key := range w.problems {
		if !r.seen[key] {
			delete(w.problems, key)
		}
	}
	cmds = append(cmds, m.mail(r), m.digest(d, ps))
	m.saveWatch()
	return tea.Batch(cmds...)
}

// judgeTabs raises the tabs nobody accounts for and reports whether a session
// of the repo works, or waits for its own subagent.
func (m *Model) judgeTabs(r *round, d *nilsson.Doc, ps *prSet, cmds *[]tea.Cmd) (working bool) {
	w, now := r.w, r.now
	busy, told := map[string]bool{}, map[string]bool{} // by session key
	waits := map[string]string{}
	for _, s := range w.round.Sessions {
		if s.Name == "" {
			continue
		}
		busy[s.Key()] = s.Log.OwnWork(now)
		told[s.Key()] = s.Status != "working" && (s.Log.Error != "" || s.Log.Decide != "")
		waits[s.Key()] = s.Log.Waits(now)
		working = working || s.Kid != nil && (s.Status == "working" || busy[s.Key()])
	}
	prsSeen := map[int]bool{}
	for _, l := range m.activity(d, ps) {
		t := l.r.tab
		if t == nil {
			continue
		}
		session := l.r.machine + "/" + l.r.agent
		working = working || l.kid && (t.Status == "working" || busy[session])
		if l.own == ownOK || l.own == ownIdle && (busy[session] || told[session]) {
			continue
		}
		key := tabKey(l.r.key, l.own)
		p := r.begin(key)
		p.About = &about{Machine: l.r.machine, Session: l.r.agent, Tab: t.ID, PR: l.pr}
		grace := tabGrace
		switch l.own {
		case ownIdle, ownGone:
			grace = idleGrace
		case ownNone:
			grace = ownerGrace
		}
		if now.Sub(p.Since) < grace {
			continue
		}
		note := "done, its tab still open"
		if l.own == ownDone {
			why, wait := m.closeIfMerged(ps, l, key, p, now, prsSeen, cmds)
			if wait {
				continue
			}
			if why != "" {
				note = why
			}
		}
		where, who := onMachine(l.r.machine), "no agent"
		if l.r.agent != "" {
			who = "agent " + l.r.agent
		}
		switch l.own {
		case ownNone:
			r.raise(key, fmt.Sprintf("unaccounted tab %q%s: %s", t.Label, where, who))
		case ownIdle:
			r.raise(key, fmt.Sprintf("idle %s in tab %q%s: no open PR, not in Waiting on you%s", l.r.agent, t.Label, where, waits[session]))
		case ownGone:
			r.raise(key, fmt.Sprintf("agent gone from tab %q%s: its session is not in Waiting on you", t.Label, where))
		case ownWait:
			text := fmt.Sprintf("tab %q%s waits on the user (%s), not in Waiting on you", t.Label, where, who)
			if t.Asks == nilsson.PromptOpen {
				text += ": " + paneAsks
			}
			r.raise(key, text)
		case ownDone:
			r.raise(key, fmt.Sprintf("finished %s in tab %q%s: %s", l.r.agent, t.Label, where, note))
		}
	}
	for key := range w.problems {
		rest, ok := strings.CutPrefix(key, "tab:")
		if !ok {
			continue
		}
		mc, _, _ := strings.Cut(rest, ":")
		if m.tabsUnread(mc) || !ps.read && strings.HasSuffix(key, tabKey("", ownIdle)) {
			r.keep(key)
		}
	}
	for pr := range w.prs {
		if !prsSeen[pr] {
			delete(w.prs, pr)
		}
	}
	return working
}

// judgeUpcoming tells herr-nilsson, once, of each upcoming item whose last wait
// is over and that has no gate. While a wait cannot be told (GitHub not read
// yet, say after a restart), what was told stays told.
func (m *Model) judgeUpcoming(r *round, d *nilsson.Doc) {
	for i, u := range d.Upcoming {
		_, _, n := splitRefs(u.What)
		if u.Issue != 0 {
			n = u.Issue
		}
		l := (*ovBuilder)(nil).upItem(u, i, n, "")
		name := strings.TrimSpace(l.refs + " " + l.title)
		key := "free\x00" + name
		switch {
		case free(u):
			text := fmt.Sprintf("free: upcoming %s waits for nothing more (%s over)", sanitized(clean1(name), digestTitle), afterNote("", u.Waits))
			// herr-nilsson sees a wait of another kind, no longer shown on the board
			if wf := strings.TrimSpace(clean1(u.WaitsFor)); wf != "" {
				text += fmt.Sprintf(`; its waits_for said "%s"`, sanitized(wf, digestWhy))
			}
			r.once(key, text)
			r.about(key, about{Issue: n})
		case slices.ContainsFunc(u.After, func(a nilsson.After) bool { _, known := m.waitDone(a); return !known }):
			r.keep(key)
		}
	}
}

// judgeDrafts tells herr-nilsson of each draft PR that has stood still for
// draftStale, once for each full day, also when its session is parked, gone or
// on hold. Until a read of the open PRs brings a list, none is judged and what
// was told stays told.
func (m *Model) judgeDrafts(r *round, ps *prSet) {
	if !ps.read || m.ov.prsStale {
		for key := range r.w.problems {
			if strings.HasPrefix(key, "draft\x00") {
				r.keep(key)
			}
		}
		return
	}
	for _, p := range ps.prs {
		if !p.IsDraft || p.Moved.IsZero() || r.now.Sub(p.Moved) < draftStale {
			continue
		}
		owner, days := m.draftOwner(p, ps), int(r.now.Sub(p.Moved)/draftStale)
		r.once(fmt.Sprintf("draft\x00%d\x00%d", p.Number, days),
			fmt.Sprintf("draft PR #%d (%s) has not moved for %d day(s): land it or close it", p.Number, owner, days))
	}
}

// draftOwner is prOwner as a stale draft's mail names it: a parked session is
// marked so, also one in no sessions file, which prOwner does not know: its live
// session holds the PR, or its spec<n>-owner name has the issue. Work parked on
// purpose gets no second session.
func (m *Model) draftOwner(p gh.OpenPR, ps *prSet) string {
	who, mc := m.prHolder(p, ps)
	if _, ok := m.parked(mc, who); ok {
		return who + ", parked"
	}
	if owner := m.prOwner(p, ps); owner != "" {
		return owner
	}
	for _, park := range m.ov.doc.Parked {
		s := ownerName.FindStringSubmatch(park.Name)
		if s != nil {
			if n, _ := strconv.Atoi(s[1]); worksOn(p, n) {
				return park.Name + ", parked"
			}
		}
		for _, s := range m.watch.round.Sessions {
			if s.Machine == park.Machine && strings.EqualFold(s.Name, park.Name) &&
				slices.ContainsFunc(m.sessionPRs(ps, s), func(q gh.OpenPR) bool { return q.Number == p.Number }) {
				return park.Name + ", parked"
			}
		}
	}
	return "needs an owner"
}

// tabsUnread reports whether machine mc's tabs are not known now.
func (m *Model) tabsUnread(mc string) bool {
	return m.ov.herdrErr[mc] != "" || mc != "" && m.ov.tabs[mc] == nil && (!m.ov.remoteRead || m.ov.herdrErr["machines"] != "")
}

// judgeWaiting raises the Waiting on you items the user cannot act on.
func (m *Model) judgeWaiting(r *round, d *nilsson.Doc) {
	for _, it := range d.Waiting {
		why, known := m.readiness(it)
		key := "wait\x00" + it.Machine + "\x00" + it.Tab + "\x00" + it.Text()
		goneKey := "gone\x00" + key
		t, gone := m.waitTab(it)
		if t == nil && !gone && it.Tab != "" {
			r.keep(goneKey) // cannot tell now
		}
		switch {
		case gone:
			key = goneKey
		case !known:
			r.keep(key)
			continue
		case why == "":
			continue
		}
		p := r.begin(key)
		p.About = &about{Machine: it.Machine, PR: it.PR, Issue: waitIssue(d, m.prSet(), it)}
		if t != nil {
			p.About.Tab = t.ID
		}
		if r.now.Sub(p.Since) >= tabGrace && !slices.Contains(r.due, key) {
			r.raise(key, notReadyText(it, why))
		}
	}
}

// notReadyText says why the user cannot act on it.
func notReadyText(it nilsson.Waiting, why string) string {
	where := ""
	if it.Tab != "" {
		where = fmt.Sprintf(" (tab %q%s)", it.Tab, onMachine(it.Machine))
	}
	return fmt.Sprintf("not ready in Waiting on you: %q%s: %s", waitAction(it), where, why)
}

// closeIfMerged closes the tab of l's done session once its PR merged, looking
// the PR up (again after tabGrace while it is not merged). wait: the tab is
// being closed or its PR's state is not in yet, so herr-nilsson is not told; else
// why is what kept the tab open, when known. A tab is closed once, also over a
// restart (p.Closed). No tab is closed while its session holds an open PR
// (prHolder), nor before the open PRs were read.
func (m *Model) closeIfMerged(ps *prSet, l actLine, key string, p *problem, now time.Time, prsSeen map[int]bool, cmds *[]tea.Cmd) (why string, wait bool) {
	w, pr, told := &m.watch, l.kidPR, p.Told > 0
	if !ps.read {
		return "", !told && m.ov.prsErr == "" // still loading
	}
	if held := m.heldPRs(ps, l.r.machine, l.r.agent); len(held) > 0 {
		p.Held = held[0].Number
		return "done, its tab still open: " + prsOpen(held), false
	}
	if pr == 0 {
		pr = l.pr
	}
	if pr == 0 {
		pr = p.Held // it left the open PRs: merged, or closed
	}
	if pr == 0 {
		return "", false
	}
	prsSeen[pr] = true
	lk, ok := w.prs[pr]
	switch {
	case !ok || ((lk.state == "OPEN" || lk.state == "unknown") && now.Sub(lk.at) >= tabGrace):
		w.prs[pr] = prLook{at: now}
		*cmds = append(*cmds, m.lookupPR(pr))
		return "", !told // decided once the state is in
	case lk.state == "":
		return "", !told
	case lk.state == "MERGED":
		switch c := p.Closed; {
		case c == nil:
			p.Closed = &try{At: now}
			*cmds = append(*cmds, m.closeDoneTab(l, key, pr))
			return "", true
		case c.Failed != "":
			return fmt.Sprintf("done, PR #%d merged; could not close the tab: %s", pr, c.Failed), false
		case now.Sub(c.At) < tabGrace:
			return "", true
		default:
			return fmt.Sprintf("done, PR #%d merged; closed the tab at %s, it is still open", pr, clockTime(c.At)), false
		}
	}
	return "", false
}

// lookupPR reads PR n's state off the model, then watches again with it.
func (m *Model) lookupPR(n int) tea.Cmd {
	c := m.c
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		st, err := c.PRState(cx, n)
		return applyMsg(func(m *Model) tea.Cmd {
			if err != nil {
				m.watch.prs[n] = prLook{state: "unknown", at: m.now()} // herr-nilsson hears of the open tab meanwhile
				return tea.Batch(func() tea.Msg { return statusMsg{err: err} }, m.watchCmd())
			}
			m.watch.prs[n] = prLook{state: st, at: m.now()}
			return m.watchCmd()
		})
	}
}

// closeDoneTab closes the tab of l's done session, whose PR pr merged: a done
// is not complete until its tab is gone. A routine close goes to the status
// line; one that fails is herr-nilsson's problem (key).
func (m *Model) closeDoneTab(l actLine, key string, pr int) tea.Cmd {
	h, mc, id, label, agent := m.herdr, l.r.machine, l.r.tab.ID, l.r.tab.Label, l.r.agent
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := h.CloseTab(cx, mc, id); err != nil {
			return applyMsg(func(m *Model) tea.Cmd {
				if p := m.watch.problems[key]; p != nil && p.Closed != nil {
					p.Closed.Failed = oneLine(err.Error())
					m.saveWatch()
				}
				return m.watchCmd()
			})
		}
		return statusMsg{text: fmt.Sprintf("closed tab %q: %s done, PR #%d merged", label, agent, pr)}
	}
}
