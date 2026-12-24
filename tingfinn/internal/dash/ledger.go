package dash

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

// The watch file, beside the decisions file, is the watch's memory: each
// problem with when it began and how often herr-nilsson was told, and each
// session with its state and progress, and what the last digest compared
// against. A restarted board goes on from it.

const (
	// firstAgain and thenAgain are how long after telling herr-nilsson of a
	// problem it is told again while unsolved: the first time, and every later one.
	firstAgain = 15 * time.Minute
	thenAgain  = 30 * time.Minute
	// incidentAfter is how often a problem was told when it becomes an
	// incident on the board.
	incidentAfter = 3
	// mailRetry is how long after a mail that could not be sent the next is tried.
	mailRetry = time.Minute
)

// problem is something herr-nilsson must solve, kept until it is gone.
type problem struct {
	Since time.Time `json:"since"` // when the board first saw it
	Text  string    `json:"text"`  // what it is, with its evidence; "" until its grace passed
	Told  int       `json:"told"`  // how often herr-nilsson was told
	First time.Time `json:"first"` // when first
	Last  time.Time `json:"last"`  // and last

	Closed *try   `json:"closed,omitempty"` // the close of its done tab
	Held   int    `json:"held,omitempty"`   // an open PR its done session held, to look up once none is
	About  *about `json:"about,omitempty"`  // what it concerns: where the board marks it
}

// due reports whether herr-nilsson must hear of p at now.
func (p *problem) due(now time.Time) bool {
	switch p.Told {
	case 0:
		return true
	case 1:
		return now.Sub(p.Last) >= firstAgain
	}
	return now.Sub(p.Last) >= thenAgain
}

// again says how often p was told before; "" when it is new.
func (p *problem) again(now time.Time) string {
	switch p.Told {
	case 0:
		return ""
	case 1:
		return fmt.Sprintf(" (told once before, first %d min ago)", mins(now.Sub(p.First)))
	}
	return fmt.Sprintf(" (told %d times before, first %d min ago)", p.Told, mins(now.Sub(p.First)))
}

func mins(d time.Duration) int { return int(d / time.Minute) }

// watched is one session as the watch last saw it.
type watched struct {
	State    string       `json:"state"` // herdr's status, done read as idle
	StateAt  time.Time    `json:"state_at"`
	Worked   time.Time    `json:"worked"`         // when it was last seen working
	Progress time.Time    `json:"progress"`       // the last log entry, commit or PR change
	Head     string       `json:"head,omitempty"` // its newest commit (sessions.Session.Head)
	PR       string       `json:"pr,omitempty"`   // its PR's state (prMark); "" = never read
	Unread   time.Time    `json:"unread"`         // when its oldest unread mail came
	Log      sessions.Log `json:"log"`
	Limit    *limitWait   `json:"limit,omitempty"`  // the usage limit it stopped on last
	Asked    *asked       `json:"asked,omitempty"`  // the last time it was asked for its next step
	Judged   *judged      `json:"judged,omitempty"` // the judge's last call about it
}

type watchFile struct {
	Version    int                 `json:"version"`
	Problems   map[string]*problem `json:"problems"`
	Sessions   map[string]*watched `json:"sessions"`
	Digest     *digest             `json:"digest,omitempty"`
	NoLogs     map[string]string   `json:"no_logs,omitempty"` // machine → why its session logs could not be read
	ParkedTabs map[string]string   `json:"parked_tabs,omitempty"`
}

func (m *Model) watchPath() string { return sidePath(m.ov.decisions, ".watch.json") }

// loadWatch reads the watch file: once on the board that watches, and on
// another, which only shows it, each time it changed. One that cannot be read
// starts empty: herr-nilsson is told again, never too little.
func (m *Model) loadWatch() {
	w, p := &m.watch, m.watchPath()
	stamp := ""
	if !m.Watch {
		stamp = nilsson.Stamp(p)
	}
	if w.problems != nil && stamp == w.stamp {
		return
	}
	w.stamp = stamp
	var f watchFile
	if p != "" {
		b, err := os.ReadFile(p)
		if err == nil {
			err = json.Unmarshal(b, &f)
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			m.setStatus("watch file: "+oneLine(err.Error()), true)
		}
	}
	w.problems, w.sessions, w.noLogs = map[string]*problem{}, map[string]*watched{}, f.NoLogs
	w.parkedTabs = f.ParkedTabs
	w.digest = f.Digest
	if w.digest != nil {
		maps.DeleteFunc(w.digest.Items, func(_ string, it *item) bool { return it == nil })
	}
	for k, v := range f.Problems {
		if v != nil {
			w.problems[k] = v
		}
	}
	for k, v := range f.Sessions {
		if v != nil {
			w.sessions[k] = v
		}
	}
}

// saveWatch writes the watch file when what it holds changed.
func (m *Model) saveWatch() {
	w, p := &m.watch, m.watchPath()
	if p == "" {
		return
	}
	b, err := json.Marshal(watchFile{Version: 1, Problems: w.problems, Sessions: w.sessions, Digest: w.digest, NoLogs: w.noLogs, ParkedTabs: w.parkedTabs})
	if err == nil {
		if bytes.Equal(b, w.saved) {
			return
		}
		w.saved = b
		err = os.MkdirAll(filepath.Dir(p), 0o755)
	}
	if err == nil {
		err = os.WriteFile(p+".tmp", b, 0o600)
	}
	if err == nil {
		err = os.Rename(p+".tmp", p)
	}
	if err != nil {
		m.setStatus("watch file: "+oneLine(err.Error()), true)
	}
}

// round is one pass of the watch: the problems it finds, against the ones kept.
type round struct {
	w    *watch
	now  time.Time
	seen map[string]bool
	due  []string // the keys herr-nilsson hears of, in the order found
}

// begin notes that the problem key holds and returns it.
func (r *round) begin(key string) *problem {
	r.seen[key] = true
	p := r.w.problems[key]
	if p == nil {
		p = &problem{Since: r.now}
		r.w.problems[key] = p
	}
	return p
}

// keep holds on to the problem key, if there is one: it cannot be judged now.
func (r *round) keep(key string) { r.seen[key] = true }

// raise notes that the problem key holds, as text; herr-nilsson hears of it when due.
func (r *round) raise(key, text string) {
	p := r.begin(key)
	p.Text = text
	if p.due(r.now) {
		r.due = append(r.due, key)
	}
}

// once notes that key holds, as text, which herr-nilsson hears of one time.
func (r *round) once(key, text string) {
	p := r.begin(key)
	p.Text = text
	if p.Told == 0 {
		r.due = append(r.due, key)
	}
}

// show puts the problem key on the board at once, telling nobody.
func (r *round) show(key, text string) {
	p := r.begin(key)
	p.Text, p.Told = text, incidentAfter
}

// mail tells herr-nilsson of every due problem in one mail, once the judge is
// done with what it was asked, so a round's problems go out together. When it cannot be
// sent, the status line says so and the problems are due again after mailRetry.
func (m *Model) mail(r *round) tea.Cmd {
	w := r.w
	if len(r.due) == 0 || w.judging != "" || !w.failed.IsZero() && r.now.Sub(w.failed) < mailRetry {
		return nil
	}
	texts, was := make([]string, len(r.due)), map[string]problem{}
	for i, key := range r.due {
		p := w.problems[key]
		texts[i], was[key] = p.Text+p.again(r.now), *p
		if p.Told == 0 {
			p.First = r.now
		}
		p.Told, p.Last = p.Told+1, r.now
	}
	text := texts[0]
	if len(texts) > 1 {
		for i := range texts {
			texts[i] = fmt.Sprintf("(%d) %s", i+1, texts[i])
		}
		text = fmt.Sprintf("%d problems: %s", len(texts), strings.Join(texts, "; "))
	}
	w.failed = time.Time{}
	_, tell := m.nilssonTeller()
	return func() tea.Msg {
		cx, cancel := ctx()
		defer cancel()
		err := tell(cx, "from tingfinn: "+text)
		if err == nil {
			return nil
		}
		return applyMsg(func(m *Model) tea.Cmd {
			w := &m.watch
			w.failed = m.now()
			for key, old := range was {
				if p := w.problems[key]; p != nil {
					p.Told, p.First, p.Last = old.Told, old.First, old.Last
				}
			}
			m.saveWatch()
			return func() tea.Msg { return statusMsg{err: err} }
		})
	}
}

// incidents is the keys of the problems herr-nilsson was told of incidentAfter
// times and that still stand, oldest first.
func (w *watch) incidents() []string {
	var keys []string
	for key, p := range w.problems {
		if p.Told >= incidentAfter {
			keys = append(keys, key)
		}
	}
	slices.SortFunc(keys, func(a, b string) int {
		if c := w.problems[a].Since.Compare(w.problems[b].Since); c != 0 {
			return c
		}
		return strings.Compare(a, b)
	})
	return keys
}

// noLogsText says that the session logs of machine mc cannot be read, and why.
func noLogsText(mc, why string) string {
	on := "this machine"
	if mc != "" {
		on = mc
	}
	return "session logs on " + on + ": " + oneLine(why)
}

// incidentRows is the snapshot's Incidents: the incidents and the machines
// whose session logs cannot be read. The screen marks them on the board.
func (m *Model) incidentRows(b *ovBuilder) {
	m.loadWatch()
	w := &m.watch
	keys := w.incidents()
	if len(keys) == 0 && len(w.noLogs) == 0 {
		return
	}
	b.headSt(fmt.Sprintf("Incidents · %d", len(keys)), errSt)
	for _, key := range keys {
		b.line("incident:"+key, "! "+w.problems[key].Text, errSt)
	}
	for _, mc := range slices.Sorted(maps.Keys(w.noLogs)) {
		b.line("no-logs:"+mc, noLogsText(mc, w.noLogs[mc]), errSt)
	}
}
