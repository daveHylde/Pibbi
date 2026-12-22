package dash

import (
	"context"
	"fmt"
	"strconv"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// tabGrace is how long a tab stays unaccounted, or a done session's tab open,
// before herr-nilsson hears of it: time for herr-nilsson to record a session it
// just started, and for a done session to close its own tab.
const tabGrace = 2 * time.Minute

// idleGrace is how long a session sits idle with no open PR, its issue on
// neither Waiting nor Upcoming, before herr-nilsson hears of it: a session waiting on CI or a reply idles a while.
const idleGrace = 10 * time.Minute

// stallAfter is how long plan work may go with no session working before the
// board raises `incident: stalled`.
const stallAfter = 10 * time.Minute

// watch is what the board has told herr-nilsson: tingfinn owns the org's live
// state and mails each transition once, so herr-nilsson never polls or diffs
// tabs itself. It lives in memory, so a restarted board tells the current ones
// again, but for a waiting item's gone tab.
type watch struct {
	since   map[string]time.Time // a tab's row key and state → when it entered that state
	told    map[string]bool      // the same keys, once told (a mail that fails is untold, so sent again)
	closed  map[string]bool      // the same keys, once their tab's close was sent
	working time.Time            // when a session last worked (or plan emptied); zero = not looked yet
	stalled bool                 // the incident for this stall went out
	prs     map[int]prLook       // a done session's open tab's PR → its state, as last looked up
	// gone is the waiting items whose tab's disappearance was told, kept in the
	// gone file (gone.go) so a restarted board does not tell it again; nil until read.
	gone map[string]bool
}

// prLook is a PR's state as looked up at a time: "" while the lookup runs,
// "unknown" when it failed; OPEN and unknown are looked up again after tabGrace
// (MERGED and CLOSED are final).
type prLook struct {
	state string
	at    time.Time
}

// watchCmd mails herr-nilsson each tab that turned unaccounted, idle, gone,
// waiting outside Waiting on you or done and outstayed its grace, and each
// Waiting on you item that has nothing open for the user, closes a done
// session's tab once its PR merged, and raises a stall. Only the board
// herr-nilsson starts watches (Watch), and only while it has read this machine's tabs.
func (m *Model) watchCmd() tea.Cmd {
	d := m.ov.doc
	if !m.Watch || d == nil || m.ov.tabs[""] == nil || m.ov.herdrErr[""] != "" {
		return nil
	}
	w, now := &m.watch, m.now()
	if w.since == nil {
		w.since, w.told, w.closed, w.prs = map[string]time.Time{}, map[string]bool{}, map[string]bool{}, map[int]prLook{}
	}
	var cmds []tea.Cmd

	working, seen, prsSeen := false, map[string]bool{}, map[int]bool{}
	for _, l := range m.activity(d, m.prSet()) {
		t := l.r.tab
		if t == nil {
			continue
		}
		working = working || (l.kid && t.Status == "working")
		if l.own == ownOK {
			continue
		}
		key := l.r.key + "\x00" + strconv.Itoa(int(l.own))
		seen[key] = true
		if _, ok := w.since[key]; !ok {
			w.since[key] = now
		}
		grace := tabGrace
		if l.own == ownIdle || l.own == ownGone {
			grace = idleGrace
		}
		if now.Sub(w.since[key]) < grace {
			continue
		}
		if l.own == ownDone && m.closeIfMerged(l, key, now, prsSeen, &cmds) {
			continue
		}
		if w.told[key] {
			continue
		}
		where, who := "", "no agent"
		if l.r.machine != "" {
			where = " on " + l.r.machine
		}
		if l.r.agent != "" {
			who = "agent " + l.r.agent
		}
		var text string
		switch l.own {
		case ownNone:
			text = fmt.Sprintf("unaccounted tab %q%s: %s", t.Label, where, who)
		case ownIdle:
			text = fmt.Sprintf("idle %s in tab %q%s: no open PR, not in Waiting on you", l.r.agent, t.Label, where)
		case ownGone:
			text = fmt.Sprintf("agent gone from tab %q%s: its session is not in Waiting on you", t.Label, where)
		case ownWait:
			text = fmt.Sprintf("tab %q%s waits on the user (%s), not in Waiting on you", t.Label, where, who)
		case ownDone:
			text = fmt.Sprintf("finished %s in tab %q%s: done, its tab still open", l.r.agent, t.Label, where)
		}
		w.told[key] = true
		cmds = append(cmds, m.mailNilsson(text, func(w *watch) { delete(w.told, key) }))
	}
	m.loadGone()
	listed := map[string]bool{} // the waiting items' keys
	for _, it := range d.Waiting {
		why, known := m.readiness(it)
		key := "wait\x00" + it.Machine + "\x00" + it.Tab + "\x00" + it.Text()
		listed[key] = true
		goneKey := "gone\x00" + key
		if t, gone := m.waitTab(it); gone {
			seen[goneKey] = true
			if _, ok := w.since[goneKey]; !ok {
				w.since[goneKey] = now
			}
			if now.Sub(w.since[goneKey]) >= tabGrace && !w.gone[key] {
				m.setGone(key, true)
				cmds = append(cmds, m.mailNotReady(it, why, func(*watch) { m.setGone(key, false) }))
			}
			continue
		} else if t != nil {
			m.setGone(key, false)
		} else if it.Tab != "" {
			seen[goneKey] = true // cannot tell now
		}
		if !known {
			seen[key] = true // cannot tell now: keep what was told
			continue
		}
		if why == "" {
			continue
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		if _, ok := w.since[key]; !ok {
			w.since[key] = now
		}
		if now.Sub(w.since[key]) < tabGrace || w.told[key] {
			continue
		}
		w.told[key] = true
		cmds = append(cmds, m.mailNotReady(it, why, func(w *watch) { delete(w.told, key) }))
	}
	for key := range w.gone {
		if !listed[key] {
			m.setGone(key, false)
		}
	}
	for key := range w.since {
		if !seen[key] {
			delete(w.since, key)
			delete(w.told, key)
			delete(w.closed, key)
		}
	}
	for pr := range w.prs {
		if !prsSeen[pr] {
			delete(w.prs, pr)
		}
	}

	switch {
	case working || len(d.Plan) == 0:
		w.working, w.stalled = now, false
	case w.working.IsZero():
		w.working = now
	case !w.stalled && now.Sub(w.working) >= stallAfter:
		w.stalled = true
		cmds = append(cmds, m.mailNilsson(fmt.Sprintf("incident: stalled: %d plan items, no session working for %d min", len(d.Plan), int(stallAfter/time.Minute)),
			func(w *watch) { w.stalled = false }))
	}
	return tea.Batch(cmds...)
}

// mailNotReady tells herr-nilsson why the user cannot act on it (mailNilsson).
func (m *Model) mailNotReady(it nilsson.Waiting, why string, undo func(*watch)) tea.Cmd {
	where := ""
	if it.Tab != "" {
		where = fmt.Sprintf(" (tab %q)", it.Tab)
		if it.Machine != "" {
			where = fmt.Sprintf(" (tab %q on %s)", it.Tab, it.Machine)
		}
	}
	return m.mailNilsson(fmt.Sprintf("not ready in Waiting on you: %q%s: %s", waitAction(it), where, why), undo)
}

// closeIfMerged closes the tab of l's done session once its PR merged, looking
// the PR up (again after tabGrace while it is not merged). It reports whether the
// tab is closed or its PR's state is not in yet, so herr-nilsson is not told.
func (m *Model) closeIfMerged(l actLine, key string, now time.Time, prsSeen map[int]bool, cmds *[]tea.Cmd) bool {
	w, pr := &m.watch, l.kidPR
	if pr == 0 {
		pr = l.pr
	}
	if pr == 0 {
		return false
	}
	prsSeen[pr] = true
	lk, ok := w.prs[pr]
	switch {
	case !ok || ((lk.state == "OPEN" || lk.state == "unknown") && now.Sub(lk.at) >= tabGrace):
		w.prs[pr] = prLook{at: now}
		*cmds = append(*cmds, m.lookupPR(pr))
		return !w.told[key] // decided once the state is in
	case lk.state == "":
		return !w.told[key]
	case lk.state == "MERGED":
		if !w.closed[key] {
			w.closed[key] = true
			*cmds = append(*cmds, m.closeDoneTab(l, pr))
		}
		return true
	}
	return false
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
// line; one that fails goes to herr-nilsson by mail.
func (m *Model) closeDoneTab(l actLine, pr int) tea.Cmd {
	h, mc, id, label, agent := m.herdr, l.r.machine, l.r.tab.ID, l.r.tab.Label, l.r.agent
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := h.CloseTab(cx, mc, id); err != nil {
			return applyMsg(func(m *Model) tea.Cmd {
				return m.mailNilsson(fmt.Sprintf("finished %s in tab %q: done, PR #%d merged; could not close the tab: %v", agent, label, pr, err), nil)
			})
		}
		return statusMsg{text: fmt.Sprintf("closed tab %q: %s done, PR #%d merged", label, agent, pr)}
	}
}

// mailNilsson sends text to herr-nilsson as tingfinn's, off the model. When the
// send fails, the status line says so and undo (if any) runs on the watch, so
// the next round sends it again.
func (m *Model) mailNilsson(text string, undo func(*watch)) tea.Cmd {
	_, tell := m.nilssonTeller()
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		err := tell(cx, "from tingfinn: "+text)
		if err == nil {
			return nil
		}
		return applyMsg(func(m *Model) tea.Cmd {
			if undo != nil {
				undo(&m.watch)
			}
			return func() tea.Msg { return statusMsg{err: err} }
		})
	}
}
