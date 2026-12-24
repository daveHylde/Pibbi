package dash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// DefaultRemind is how often the board reminds the user about the top waiting
// item that is not red.
const DefaultRemind = 2 * time.Hour

const (
	// redRemind is how often it reminds about a red one.
	redRemind = 15 * time.Minute // and about a production incident in quiet hours
	// pingWindow is how long a new item waits for others to share its notification.
	pingWindow = 2 * time.Minute
	// pingGap is the least time between two notifications, a failed one too.
	pingGap = time.Minute
	// pingNamed is how many items a shared notification names.
	pingNamed = 3
)

// pingItem is what the board remembers about one waiting item.
type pingItem struct {
	Seen   time.Time `json:"seen"`   // when the board first saw it: its wait when herr-nilsson gave no since
	Ready  time.Time `json:"ready"`  // when it was first ready for the user
	Pinged time.Time `json:"pinged"` // the last notification that named it; zero = none
	// Marked is when it was first ready and marked a production incident; zero =
	// it is not marked, or not yet ready.
	Marked time.Time `json:"marked"`
}

// pings is the board's memory of what it told the user, kept in the ping file.
type pings struct {
	items   map[string]*pingItem // nil until read
	tried   time.Time            // the last notification tried
	sending bool
	// quietErr is the unreadable quiet-hours setting on the status line.
	quietErr string
}

// sidePath is the board's own file beside the decisions file, named like it
// with suffix; "" = none, what it holds lasting only as long as the board.
func sidePath(decisions, suffix string) string {
	if decisions == "" {
		return ""
	}
	base, ok := strings.CutSuffix(decisions, ".decisions.json")
	if !ok {
		base = strings.TrimSuffix(decisions, ".json")
	}
	return base + suffix
}

type pingFile struct {
	Version int                  `json:"version"`
	Items   map[string]*pingItem `json:"items"`
}

// loadPings reads the ping file once. One that cannot be read starts empty:
// what waits is then pinged again, never lost.
func (m *Model) loadPings() {
	if m.pings.items != nil {
		return
	}
	var f pingFile
	if p := sidePath(m.ov.decisions, ".pings.json"); p != "" {
		b, err := os.ReadFile(p)
		if err == nil {
			err = json.Unmarshal(b, &f)
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			m.setStatus("ping file: "+oneLine(err.Error()), true)
		}
	}
	m.pings.items = map[string]*pingItem{}
	for k, it := range f.Items {
		if it != nil {
			m.pings.items[k] = it
		}
	}
}

func (m *Model) savePings() {
	p := sidePath(m.ov.decisions, ".pings.json")
	if p == "" {
		return
	}
	b, err := json.Marshal(pingFile{Version: 1, Items: m.pings.items})
	if err == nil {
		err = os.MkdirAll(filepath.Dir(p), 0o755)
	}
	if err == nil {
		err = os.WriteFile(p+".tmp", b, 0o600)
	}
	if err == nil {
		err = os.Rename(p+".tmp", p)
	}
	if err != nil {
		m.setStatus("ping file: "+oneLine(err.Error()), true)
	}
}

// pingKey is a listed item's identity: the same tab asking the same thing.
func pingKey(w nilsson.Waiting) string {
	return "listed\x00" + w.Machine + "\x00" + w.Tab + "\x00" + w.Text()
}

// liveKey is the identity of what herdr shows waiting in a tab.
func liveKey(machine string, t *nilsson.Tab) string {
	return "live\x00" + machine + "\x00" + t.Label
}

// waitSince is when w, remembered as key, started waiting: herr-nilsson's
// since, else when the board first saw it.
func (m *Model) waitSince(w nilsson.Waiting, key string) time.Time {
	m.loadPings()
	if it := m.pings.items[key]; w.Since.IsZero() && it != nil {
		return it.Seen
	}
	return w.Since
}

// pingEntry is one item on Waiting on you now.
type pingEntry struct {
	key, was string // was: the key of the unranked row it replaced
	w        nilsson.Waiting
	tab      *nilsson.Tab
	ready    bool
}

// pingEntries is what Waiting on you holds, in the table's order.
func (m *Model) pingEntries() (out []pingEntry) {
	var waiting, later []nilsson.Waiting
	if m.ov.doc != nil {
		waiting = m.ov.doc.Waiting
	}
	listed := func(w nilsson.Waiting, ready bool) {
		e := pingEntry{key: pingKey(w), w: w, ready: ready}
		if t, _ := m.waitTab(w); t != nil {
			e.tab, e.was = t, liveKey(w.Machine, t)
			// A proposal's open card is its own ping, herdr's: no second one.
			if m.ov.doc != nil {
				if k, ok := kidFor(m.ov.doc.Kids, w.Machine, *t); ok && k.Proposal {
					return
				}
			}
		}
		out = append(out, e)
	}
	for _, w := range waiting {
		if m.notReady(w) == "" {
			listed(w, true)
		} else {
			later = append(later, w)
		}
	}
	for _, l := range m.liveWaiting(waiting) {
		out = append(out, pingEntry{key: liveKey(l.wait.Machine, l.tab), w: l.wait, tab: l.tab, ready: true})
	}
	for _, w := range later {
		listed(w, false)
	}
	return out
}

// trackPings brings the memory in line with entries: a new item is noted, one
// that left is forgotten. What is in a machine's tabs that were not read is kept.
func (m *Model) trackPings(entries []pingEntry, now time.Time) {
	items, changed, added := m.pings.items, false, false
	here := map[string]bool{}
	for _, e := range entries {
		here[e.key] = true
		it := items[e.key]
		if it == nil {
			if it = items[e.was]; it != nil {
				delete(items, e.was)
			} else {
				it = &pingItem{Seen: now}
			}
			items[e.key], changed, added = it, true, true
		}
		if e.ready && it.Ready.IsZero() {
			it.Ready, changed = now, true
		}
		switch {
		case !e.w.ProductionIncident && !it.Marked.IsZero():
			it.Marked, changed = time.Time{}, true
		case e.w.ProductionIncident && e.ready && it.Marked.IsZero():
			it.Marked, changed = now, true
		}
	}
	for k := range items {
		if here[k] {
			continue
		}
		if rest, ok := strings.CutPrefix(k, "live\x00"); ok {
			machine, _, _ := strings.Cut(rest, "\x00")
			if _, read := m.ov.tabs[machine]; !read {
				continue
			}
		}
		delete(items, k)
		changed = true
	}
	if changed {
		m.savePings()
	}
	if added {
		m.ovRebuild() // the new items' waits
	}
}

// pingCmd tells the user, through herdr's notification, about what started
// waiting on them: once for all that did within pingWindow. Else it reminds them
// about the top item, sooner when it is red. A notification counts as sent only
// once herdr took it. Quiet hours hold all of it but the production incidents: a
// marked item is pinged when it was not since it got the mark, and the first one
// is reminded about as a red item is. When they end, what was not pinged since
// shares one notification.
func (m *Model) pingCmd() tea.Cmd {
	now := m.now()
	held, ended := m.quietHours(now)
	if !held {
		if cmd := m.rolloutPing(now); cmd != nil {
			return cmd
		}
	}
	// Without this machine's tabs or the files, what waits is not known.
	if _, read := m.ov.tabs[""]; !read || m.ov.docErr != "" {
		return nil
	}
	m.loadPings()
	entries := m.pingEntries()
	m.trackPings(entries, now)
	if m.pings.sending || now.Sub(m.pings.tried) < pingGap {
		return nil
	}
	if held {
		entries = slices.DeleteFunc(entries, func(e pingEntry) bool { return !e.w.ProductionIncident })
	}

	var due []pingEntry
	var oldest time.Time
	var top *pingEntry
	seen := map[string]bool{}
	for i, e := range entries {
		if !e.ready {
			continue
		}
		if top == nil {
			top = &entries[i]
		}
		it := m.pings.items[e.key]
		// after is what the last ping must not be before; since, how long e has waited for one.
		after, since := ended, it.Ready
		if held {
			after, since = it.Marked, it.Marked
		}
		if !it.Pinged.IsZero() && !it.Pinged.Before(after) || seen[e.key] {
			continue
		}
		seen[e.key] = true
		due = append(due, e)
		if oldest.IsZero() || since.Before(oldest) {
			oldest = since
		}
	}

	agent := m.nilssonAgent()
	title := agent + ": waiting on you"
	switch {
	case len(due) > 0 && now.Sub(oldest) >= pingWindow:
		if len(due) > 1 {
			title = fmt.Sprintf("%s: %d things wait on you", agent, len(due))
		}
	case top != nil && m.Remind > 0:
		every := m.Remind
		if u, _, _ := urgency(top.w); u == "red" || held {
			every = min(every, redRemind)
		}
		// In quiet hours one not pinged since its mark gets that ping first.
		if it := m.pings.items[top.key]; it.Pinged.IsZero() || held && it.Pinged.Before(it.Marked) || now.Sub(it.Pinged) < every {
			return nil
		}
		title, due = agent+": still waiting on you", []pingEntry{*top}
	default:
		return nil
	}

	var parts, keys []string
	for _, e := range due {
		_, gone := m.waitTab(e.w)
		parts = append(parts, clean1(waitAction(e.w))+" · tab "+waitPlace(e.w, e.tab, gone, 0))
		keys = append(keys, e.key)
	}
	if more := len(parts) - pingNamed; more > 0 {
		parts = append(parts[:pingNamed], fmt.Sprintf("and %d more", more))
	}
	body := strings.Join(parts, "; ")
	m.pings.sending, m.pings.tried = true, now
	h := m.herdr
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		err := h.Notify(cx, title, body)
		return applyMsg(func(m *Model) tea.Cmd {
			m.pings.sending = false
			if err != nil {
				m.setStatus(oneLine(err.Error()), true)
				return nil
			}
			m.setStatus("pinged you: "+body, false)
			for _, k := range keys {
				if it := m.pings.items[k]; it != nil {
					it.Pinged = now
				}
			}
			m.savePings()
			return nil
		})
	}
}
