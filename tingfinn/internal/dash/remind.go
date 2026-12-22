package dash

import (
	"context"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// DefaultRemind is how often the board re-pings the user about the top waiting item.
const DefaultRemind = 2 * time.Hour

// remindGap is the least time between any two reminders.
const remindGap = time.Minute

// reminder re-pings the user about the top waiting item only: herr-nilsson
// takes them through the queue one item at a time, so one ping names the one
// thing to do, never one ping per item.
type reminder struct {
	key     string    // the top item it last saw
	last    time.Time // when it last pinged about key, else when key was raised
	lastAny time.Time // when it last pinged at all
}

// due reports whether to ping at now about the top item key (raised at since;
// zero = unknown), every apart, and records the ping. An empty key or every <= 0
// never pings.
func (r *reminder) due(key string, since, now time.Time, every time.Duration) bool {
	if every <= 0 || key == "" {
		r.key = ""
		return false
	}
	if key != r.key {
		r.key, r.last = key, since
		if since.IsZero() || since.After(now) {
			r.last = now
		}
	}
	if now.Sub(r.last) < every || now.Sub(r.lastAny) < remindGap {
		return false
	}
	r.last, r.lastAny = now, now
	return true
}

// remindCmd pings the user when the top waiting item that is ready for them is
// due a reminder. The
// place to act is always herr-nilsson's pane: it puts the item to the user.
func (m *Model) remindCmd() tea.Cmd {
	key, since, what := "", time.Time{}, ""
	if d := m.ov.doc; d != nil {
		for _, w := range d.Waiting {
			if m.notReady(w) == "" {
				key, since, what = w.Machine+"\x00"+w.Tab+"\x00"+w.Text(), w.Since, w.Text()
				break
			}
		}
	}
	if !m.rem.due(key, since, m.now(), m.Remind) {
		return nil
	}
	h, agent := m.herdr, m.nilssonAgent()
	title, body := agent+": waiting on you", clean1(what)+" · go to "+agent+"'s pane"
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := h.Notify(cx, title, body); err != nil {
			return statusMsg{err: err}
		}
		return statusMsg{text: "reminded you: " + clean1(what)}
	}
}
