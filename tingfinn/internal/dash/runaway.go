package dash

// A runaway command fills the temp directory (tmpWarn and still growing) or one
// session folder (folderLimit): its session is warned, and two minutes later it
// is stopped if the space still grows, or at once at tmpRed of the temp
// directory. Only the command and what it started is stopped, and only when it
// is clear which one it is; else herr-nilsson is told. A session folder at
// folderLimit is warned about whether or not it grows.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

const (
	folderLimit = 50 << 30        // a session folder's bytes from which it is a runaway's
	warnFor     = 2 * time.Minute // between the warning and the stop
	killGrace   = 5 * time.Second // between SIGTERM and SIGKILL

	// The space grows when it gained growBytes or growFiles within growWindow;
	// an entry is being filled when it gained entryBytes or entryFiles since the
	// last look. A command not found for unclearFor of growth is unclear.
	growWindow = 30 * time.Second
	growBytes  = 10 << 20
	growFiles  = 200
	entryBytes = 1 << 20
	entryFiles = 20
	unclearFor = 30 * time.Second

	wizardStep = "extensions/wizard/step.sh"
)

// amount is what a place or an entry holds at one time.
type amount struct {
	at           time.Time
	bytes, files uint64
	// of a place: the command seen filling it, and what of the growth since the
	// read before was in its entries
	by               int
	byBytes, byFiles uint64
}

// grewBy reports whether a holds that much more than b.
func (a amount) grewBy(b amount, bytes, files uint64) bool {
	return a.bytes >= b.bytes+bytes || a.files >= b.files+files
}

// spot is what was seen of one place that is over its limit: the temp directory
// (key "") or a session folder (its name).
type spot struct {
	samples      []amount
	growingSince time.Time // zero = not growing
	quietSince   time.Time
	entries      map[string]amount // the measured entries at the last look
	seen         map[string]bool   // the names there were then
}

// growing adds a and reports whether the place grew within growWindow.
func (s *spot) growing(a amount) bool {
	s.samples = append(s.samples, a)
	for len(s.samples) > 2 && !s.samples[1].at.After(a.at.Add(-growWindow)) {
		s.samples = s.samples[1:]
	}
	grows := len(s.samples) > 1 && a.grewBy(s.samples[0], growBytes, growFiles)
	switch {
	case !grows:
		s.growingSince = time.Time{}
		if s.quietSince.IsZero() {
			s.quietSince = a.at
		}
	default:
		s.quietSince = time.Time{}
		if s.growingSince.IsZero() {
			s.growingSince = a.at
		}
	}
	return grows
}

// accounts reports whether the command pid wrote most of the growth: at least
// half of the bytes, and of the files, that the place gained enough of to grow.
func (s *spot) accounts(pid int) bool {
	first, last := s.samples[0], s.samples[len(s.samples)-1]
	var bytes, files uint64
	for _, a := range s.samples[1:] {
		if a.by == pid {
			bytes, files = bytes+a.byBytes, files+a.byFiles
		}
	}
	most := func(mine, from, to, grow uint64) bool { return to < from+grow || 2*mine >= to-from }
	return most(bytes, first.bytes, last.bytes, growBytes) && most(files, first.files, last.files, growFiles)
}

// warning is a command that was told it will be stopped.
type warning struct {
	Cmd          string         `json:"cmd"`
	PID          int            `json:"pid"`
	Session      int            `json:"session"`
	SessionStart string         `json:"sessionStart"`
	At           time.Time      `json:"at"`
	Tree         map[int]string `json:"tree"` // its processes, seen so far, with their start times
}

// runaways is what the leading board keeps, on disk too, so that each mail is
// sent once: by place, the warnings, when herr-nilsson heard that nothing could
// be stopped, when a command was stopped, and when a session folder's size was
// warned about.
type runaways struct {
	Warned  map[string]*warning  `json:"warned"`
	Told    map[string]time.Time `json:"told"`
	Stopped map[string]time.Time `json:"stopped"`
	Full    map[string]time.Time `json:"full"`
}

// fillPlace is one place over its limit, as read now.
type fillPlace struct {
	key, dir string
	now      amount
	full     bool // at tmpRed: stopped at once
	entries  []entryUse
	seen     map[string]bool // every name there is
}

// look is what one round of the watch read.
type look struct {
	table  []proc
	set    sessionSet
	places []fillPlace
}

func (m *Model) loadRunaways() {
	if m.runs.Warned != nil {
		return
	}
	if m.tmpState != "" {
		if b, err := os.ReadFile(filepath.Join(m.tmpState, "runaway.json")); err == nil {
			json.Unmarshal(b, &m.runs)
		}
	}
	if m.runs.Warned == nil {
		m.runs.Warned = map[string]*warning{}
	}
	if m.runs.Told == nil {
		m.runs.Told = map[string]time.Time{}
	}
	if m.runs.Stopped == nil {
		m.runs.Stopped = map[string]time.Time{}
	}
	if m.runs.Full == nil {
		m.runs.Full = map[string]time.Time{}
	}
}

func (m *Model) saveRunaways() {
	if m.tmpState == "" {
		return
	}
	b, err := json.Marshal(m.runs)
	f := filepath.Join(m.tmpState, "runaway.json")
	if err == nil {
		err = os.WriteFile(f+".tmp", b, 0o600)
	}
	if err == nil {
		err = os.Rename(f+".tmp", f)
	}
	if err != nil {
		m.setStatus("runaway file: "+oneLine(err.Error()), true)
	}
}

// runawayCmd looks at the places over their limit: the temp directory, and on
// its own, as a walk of a folder that large takes its time, the session folders.
func (m *Model) runawayCmd() tea.Cmd {
	m.loadRunaways()
	return tea.Batch(m.tmpLookCmd(), m.folderLookCmd())
}

// tmpLookCmd reads the processes and the entries they hold, when the temp
// directory is nearly full.
func (m *Model) tmpLookCmd() tea.Cmd {
	if m.lookingTmp {
		return nil
	}
	t := m.tmp
	if t.failed || t.pct() < tmpWarn {
		m.forget(nil, false)
		return nil
	}
	m.lookingTmp = true
	pl := fillPlace{dir: m.TmpDir, now: amount{at: m.now(), bytes: t.usedBytes, files: t.usedFiles}, full: t.pct() >= tmpRed}
	root, states, measure, procs := m.sessionRoot, m.sessionStates, m.measureTmp, m.procs
	var before map[string]bool
	if s := m.spots[pl.key]; s != nil {
		before = s.seen
	}
	return func() tea.Msg {
		l := look{table: procs(), set: readSessionSet(states, root)}
		held := map[string]bool{}
		for _, p := range l.table {
			for _, name := range p.holds(pl.dir) {
				held[name] = true
			}
		}
		// what is held, and what is new, held or not
		pl.seen = map[string]bool{}
		pl.entries, _ = measure(pl.dir, func(name string) bool {
			pl.seen[name] = true
			return held[name] || before != nil && !before[name]
		})
		l.places = []fillPlace{pl}
		return applyMsg(func(m *Model) tea.Cmd {
			m.lookingTmp = false
			return m.judgeRunaways(l, false)
		})
	}
}

// folderLookCmd walks the session folders that were last seen at folderLimit.
// Until they were walked once, what is kept of them stays.
func (m *Model) folderLookCmd() tea.Cmd {
	if m.lookingFolders || !m.folders.read {
		return nil
	}
	var folders []string
	for _, e := range m.folders.entries {
		if e.bytes >= folderLimit {
			folders = append(folders, e.name)
		}
	}
	for key := range m.runs.Warned {
		if key != "" && !slices.Contains(folders, key) {
			folders = append(folders, key)
		}
	}
	if len(folders) == 0 {
		m.forget(nil, true)
		return nil
	}
	m.lookingFolders = true
	now, root, states, measure, procs := m.now(), m.sessionRoot, m.sessionStates, m.measureTmp, m.procs
	return func() tea.Msg {
		l := look{table: procs(), set: readSessionSet(states, root)}
		for _, name := range folders {
			pl := fillPlace{key: name, dir: filepath.Join(root, name), now: amount{at: now}}
			pl.entries, _ = measure(pl.dir, nil)
			pl.seen = map[string]bool{}
			for _, e := range pl.entries {
				pl.seen[e.name] = true
				pl.now.bytes += e.bytes
				pl.now.files += e.files
			}
			if pl.now.bytes >= folderLimit {
				l.places = append(l.places, pl)
			}
		}
		return applyMsg(func(m *Model) tea.Cmd {
			m.lookingFolders = false
			return m.judgeRunaways(l, true)
		})
	}
}

// forget drops what was kept of the places, session folders or the temp
// directory, that are not over their limit.
func (m *Model) forget(places []fillPlace, folders bool) {
	gone := func(key string) bool {
		return (key != "") == folders && !slices.ContainsFunc(places, func(p fillPlace) bool { return p.key == key })
	}
	before := len(m.runs.Warned) + len(m.runs.Told) + len(m.runs.Full)
	maps.DeleteFunc(m.spots, func(k string, _ *spot) bool { return gone(k) })
	maps.DeleteFunc(m.runs.Warned, func(k string, _ *warning) bool { return gone(k) })
	maps.DeleteFunc(m.runs.Told, func(k string, _ time.Time) bool { return gone(k) })
	maps.DeleteFunc(m.runs.Full, func(k string, _ time.Time) bool { return gone(k) })
	if before != len(m.runs.Warned)+len(m.runs.Told)+len(m.runs.Full) {
		m.saveRunaways()
	}
}

// judgeRunaways warns, stops or tells herr-nilsson of what l shows.
func (m *Model) judgeRunaways(l look, folders bool) tea.Cmd {
	m.forget(l.places, folders)
	if m.spots == nil {
		m.spots = map[string]*spot{}
	}
	all := byPID(l.table)
	var cmds []tea.Cmd
	for _, pl := range l.places {
		// a place being stopped is not judged, nor by a look begun before the stop's result was in
		if end, ok := m.stops[pl.key]; ok && (end.IsZero() || !pl.now.at.After(end)) {
			continue
		}
		s := m.spots[pl.key]
		if s == nil {
			s = &spot{}
			m.spots[pl.key] = s
		}
		cmds = append(cmds, m.judgePlace(pl, s, l, all))
		if pl.key != "" {
			cmds = append(cmds, m.warnFolder(pl, s, l, all))
		}
	}
	m.saveRunaways()
	return tea.Batch(cmds...)
}

// holding is who fills a place.
type holding struct {
	commands map[int]proc // the commands whose processes hold a filled entry, by their first process
	sessions map[int]proc // and their sessions, by the command
	holders  []int        // the processes that hold one
	others   bool         // one of them is no command's
	names    []string     // the filled entries
	// the growth of the filled entries, and of new ones named as they are
	bytes, files uint64
}

// commandOf is p's session and the command of it that p belongs to: the
// session's child that leads its own process group. ok is false for a process
// of no session, and for the session itself and what shares its group.
func commandOf(all map[int]proc, set sessionSet, p proc) (session, command proc, ok bool) {
	if set.isPi(p) {
		return p, p, false
	}
	for seen := map[int]bool{}; !seen[p.PID]; {
		seen[p.PID] = true
		parent, found := all[p.PPID]
		if !found {
			break
		}
		if set.isPi(parent) {
			return parent, p, p.PGRP != parent.PGRP
		}
		p = parent
	}
	return proc{}, proc{}, false
}

// holdersOf finds who holds the entries of pl that grew since s's last look.
func (m *Model) holdersOf(pl fillPlace, s *spot, l look, all map[int]proc) holding {
	h := holding{commands: map[int]proc{}, sessions: map[int]proc{}}
	filled, entries := map[string]amount{}, map[string]amount{} // filled: by how much
	for _, e := range pl.entries {
		a := amount{at: pl.now.at, bytes: e.bytes, files: e.files}
		entries[e.name] = a
		before, known := s.entries[e.name]
		switch {
		case known && a.grewBy(before, entryBytes, entryFiles):
			filled[e.name] = amount{bytes: a.bytes - min(before.bytes, a.bytes), files: a.files - min(before.files, a.files)}
		case !known && s.seen != nil && !s.seen[e.name]:
			filled[e.name] = a
		}
	}
	s.entries, s.seen = entries, pl.seen
	warned := m.runs.Warned[pl.key]
	held := map[string]bool{}
	for _, p := range l.table {
		var names []string
		for _, n := range p.holds(pl.dir) {
			held[n] = true
			if _, ok := filled[n]; ok {
				names = append(names, n)
			}
		}
		if len(names) == 0 {
			continue
		}
		h.holders = append(h.holders, p.PID)
		for _, n := range names {
			if !slices.Contains(h.names, n) {
				h.names = append(h.names, n)
			}
		}
		// one that left its parent is still the warned command's
		if warned != nil && warned.Tree[p.PID] == p.Start {
			if root, ok := all[warned.PID]; ok && warned.Tree[root.PID] == root.Start {
				p = root
			} else if session, ok := all[warned.Session]; ok && session.Start == warned.SessionStart {
				h.commands[warned.PID], h.sessions[warned.PID] = p, session
				continue
			}
		}
		session, command, ok := commandOf(all, l.set, p)
		if !ok {
			h.others = true
			continue
		}
		h.commands[command.PID], h.sessions[command.PID] = command, session
	}
	groups := map[string]bool{}
	for _, n := range h.names {
		groups[nameGroup(n)] = true
	}
	for n, a := range filled {
		// one made and done between two looks is nobody's to be seen holding
		if slices.Contains(h.names, n) || groups[nameGroup(n)] && !held[n] {
			h.bytes, h.files = h.bytes+a.bytes, h.files+a.files
		}
	}
	return h
}

// grow adds to tree the processes of l that the command pid started: its
// descendants, those of its process group, and theirs.
func grow(table []proc, pid int, tree map[int]string) {
	alive := func(p proc) bool { s, ok := tree[p.PID]; return ok && s == p.Start }
	all := byPID(table)
	// The group of pid is the command's while its first process is the one seen,
	// or one seen in the tree is in it: empty, its number is anyone's again.
	root, running := all[pid]
	ours := running && (tree[pid] == "" || tree[pid] == root.Start) ||
		slices.ContainsFunc(table, func(p proc) bool { return alive(p) && p.PGRP == pid })
	for again := true; again; {
		again = false
		for _, p := range table {
			if alive(p) {
				continue
			}
			parent, ok := all[p.PPID]
			if ok && alive(parent) || ours && (p.PID == pid || p.PGRP == pid) {
				tree[p.PID], again = p.Start, true
			}
		}
	}
}

// targets are the processes of tree that may be stopped. A session, a wizard,
// herdr and a board may not, nor what they started, nor what runs them. kept
// says what is in the way.
func targets(table []proc, set sessionSet, tree map[int]string) (out []proc, kept string) {
	all := byPID(table)
	in := func(p proc) bool { s, ok := tree[p.PID]; return ok && s == p.Start }
	protected := map[int]bool{}
	for _, p := range table {
		if !in(p) {
			continue
		}
		why := ""
		switch {
		case slices.ContainsFunc(p.Argv, func(a string) bool { return strings.HasSuffix(a, wizardStep) }):
			why = "a wizard's step"
		case set.isPi(p):
			why = "a session"
		case p.PID == os.Getpid() || p.Comm == "tingfinn" || p.Comm == "herdr":
			why = "the board or herdr"
		default:
			continue
		}
		kept = why
		for q, seen := p, map[int]bool{}; in(q) && !seen[q.PID]; q = all[q.PPID] {
			seen[q.PID], protected[q.PID] = true, true
		}
		below := map[int]string{p.PID: p.Start}
		grow(table, p.PID, below)
		for pid := range below {
			protected[pid] = true
		}
	}
	for _, p := range table {
		if in(p) && !protected[p.PID] {
			out = append(out, p)
		}
	}
	return out, kept
}

// stoppable are the processes of w's tree that may be signalled, as table and
// set show them; kept says why none is: a herr-nilsson's command, or those that
// fill the place are protected.
func stoppable(table []proc, set sessionSet, w *warning, holders []int) (free []proc, kept string) {
	if strings.HasPrefix(set.label(w.Session, w.SessionStart), "herr-nilsson") {
		return nil, "herr-nilsson's"
	}
	free, kept = targets(table, set, w.Tree)
	all := byPID(table)
	alive := slices.DeleteFunc(slices.Clone(holders), func(pid int) bool { _, ok := all[pid]; return !ok })
	mayStop := func(pid int) bool { return slices.ContainsFunc(free, func(p proc) bool { return p.PID == pid }) }
	if len(free) == 0 || len(alive) > 0 && !slices.ContainsFunc(alive, mayStop) {
		return nil, cmp.Or(kept, "not to be found")
	}
	return free, ""
}

// judgePlace warns, stops or tells for one place.
func (m *Model) judgePlace(pl fillPlace, s *spot, l look, all map[int]proc) tea.Cmd {
	now, growing := pl.now.at, s.growing(pl.now)
	h := m.holdersOf(pl, s, l, all)
	if !growing && !s.quietSince.IsZero() && now.Sub(s.quietSince) >= warnFor {
		delete(m.runs.Told, pl.key)
	}
	var command, session proc
	clear := len(h.commands) == 1 && !h.others
	if clear {
		for pid, c := range h.commands {
			command, session = c, h.sessions[pid]
			command.PID = pid
		}
		last := &s.samples[len(s.samples)-1]
		last.by, last.byBytes, last.byFiles = command.PID, h.bytes, h.files
		clear = growing && s.accounts(command.PID)
	}
	w := m.runs.Warned[pl.key]
	if w != nil {
		grow(l.table, w.PID, w.Tree)
		running := slices.ContainsFunc(l.table, func(p proc) bool { start, ok := w.Tree[p.PID]; return ok && start == p.Start })
		due := now.Sub(w.At) >= warnFor
		switch {
		case !running || clear && command.PID != w.PID:
			delete(m.runs.Warned, pl.key)
		case !growing:
			if due && len(s.samples) > 1 {
				delete(m.runs.Warned, pl.key)
			}
		case (pl.full || due) && !clear:
			return m.tellOnce(pl, l, fmt.Sprintf("since `%s` (session %s) was warned it is not clear which command fills it, so nothing is stopped",
				w.Cmd, l.set.label(w.Session, w.SessionStart)))
		case pl.full || due:
			why := "the space was still growing two minutes after the warning"
			if pl.full {
				why = fmt.Sprintf("%s reached %d%%", pl.dir, tmpRed)
			}
			return m.stop(pl, h, w, why)
		}
		return nil
	}
	if !growing {
		return nil
	}
	if !clear {
		if now.Sub(s.growingSince) < unclearFor || now.Sub(m.runs.Stopped[pl.key]) < warnFor {
			return nil
		}
		return m.tellOnce(pl, l, "it is not clear which command fills it, so nothing is stopped")
	}
	w = &warning{Cmd: commandLine(command), PID: command.PID, Session: session.PID, SessionStart: session.Start, At: now, Tree: map[int]string{}}
	grow(l.table, w.PID, w.Tree)
	if _, kept := stoppable(l.table, l.set, w, h.holders); kept != "" {
		return m.tellKept(pl, l, w, kept)
	}
	if pl.full {
		return m.stop(pl, h, w, fmt.Sprintf("%s reached %d%%", pl.dir, tmpRed))
	}
	m.runs.Warned[pl.key] = w
	delete(m.runs.Told, pl.key) // unclear again is news again
	at := now.Add(warnFor).Format("15:04:05")
	what := m.filling(pl, h.names)
	limit := ""
	if pl.key == "" {
		limit = fmt.Sprintf(", and at once if %s reaches %d%%", pl.dir, tmpRed)
	}
	return m.send(l, session,
		fmt.Sprintf("urgent: your command `%s` fills %s. It is stopped at %s if the space still grows%s. Stop it, or remove what it writes.", w.Cmd, what, at, limit),
		fmt.Sprintf("warned: `%s` (session %s) fills %s; it is stopped at %s if still growing", w.Cmd, l.set.label(session.PID, session.Start), what, at))
}

// warnFolder warns, once while it is at folderLimit, of a session folder that got
// no command's warning, growing or not: its session and herr-nilsson, or he
// alone when no running session owns it. It waits for the second read, which can
// tell a growing one, whose command's warning then says it.
func (m *Model) warnFolder(pl fillPlace, s *spot, l look, all map[int]proc) tea.Cmd {
	if len(s.samples) < 2 || !m.runs.Full[pl.key].IsZero() {
		return nil
	}
	m.runs.Full[pl.key] = pl.now.at
	if m.runs.Warned[pl.key] != nil {
		return nil
	}
	holds := fmt.Sprintf("%s holds %s", pl.dir, size(pl.now.bytes))
	for _, f := range l.set.folders {
		if p, ok := all[f.PID]; ok && p.Start == f.Started && filepath.Base(f.Path) == pl.key {
			return m.send(l, p,
				fmt.Sprintf("urgent: your session folder %s. Nothing is being stopped; a command seen still growing it is warned, and stopped two minutes later if the folder still grows. Remove what you no longer need.", holds),
				fmt.Sprintf("warned: session %s: its session folder %s; nothing is being stopped (a command seen still growing it is warned, then stopped)", l.set.label(p.PID, p.Start), holds))
		}
	}
	_, tell := m.nilssonTeller()
	return func() tea.Msg {
		err := sayNilsson(tell, fmt.Sprintf("the session folder %s and no running session owns it, so only you are told; nothing is being stopped", holds))
		if err == nil {
			return nil
		}
		return applyMsg(func(m *Model) tea.Cmd {
			delete(m.runs.Full, pl.key)
			m.saveRunaways()
			m.setStatus(oneLine(err.Error()), true)
			return nil
		})
	}
}

// commandLine is the command as a message names it.
func commandLine(p proc) string {
	s := oneLine(strings.Join(p.Argv, " "))
	if s == "" {
		s = p.Comm
	}
	if r := []rune(s); len(r) > 120 {
		s = string(r[:120]) + "…"
	}
	return s
}

// filling says which place is filled, how full it is and by what.
func (m *Model) filling(pl fillPlace, names []string) string {
	groups := map[string]uint64{}
	for _, e := range pl.entries {
		if slices.Contains(names, e.name) {
			groups[nameGroup(e.name)] += e.bytes
		}
	}
	var parts []string
	for _, k := range slices.Sorted(maps.Keys(groups)) {
		parts = append(parts, k+" "+size(groups[k]))
	}
	if pl.key != "" {
		return fmt.Sprintf("the session folder %s, which holds %s", pl.dir, size(pl.now.bytes))
	}
	return fmt.Sprintf("%s, %d%% full (%s)", pl.dir, m.tmp.pct(), strings.Join(parts, ", "))
}

// tellKept tells herr-nilsson, once, that w fills the place and is not stopped.
func (m *Model) tellKept(pl fillPlace, l look, w *warning, kept string) tea.Cmd {
	return m.tellOnce(pl, l, fmt.Sprintf("`%s` (session %s) fills it, but it is %s; nothing is stopped",
		w.Cmd, l.set.label(w.Session, w.SessionStart), kept))
}

// tellOnce tells herr-nilsson, once, why nothing is stopped, with what is known
// of what fills the place.
func (m *Model) tellOnce(pl fillPlace, l look, why string) tea.Cmd {
	if !m.runs.Told[pl.key].IsZero() {
		return nil
	}
	m.runs.Told[pl.key] = pl.now.at
	_, tell := m.nilssonTeller()
	measure, set, table, pct := m.measureTmp, l.set, l.table, m.tmp.pct()
	return func() tea.Msg {
		var what string
		if pl.key == "" {
			entries, _ := measure(pl.dir, nil)
			what = fmt.Sprintf("%s is %d%% full and growing; %s", pl.dir, pct, groupList(entries, pl.now.at, holderSessions(pl.dir, table, set)))
		} else {
			what = fmt.Sprintf("the session folder %s holds %s and is growing", pl.dir, size(pl.now.bytes))
		}
		err := sayNilsson(tell, what+": "+why)
		if err == nil {
			return nil
		}
		return applyMsg(func(m *Model) tea.Cmd {
			delete(m.runs.Told, pl.key)
			m.saveRunaways()
			m.setStatus(oneLine(err.Error()), true)
			return nil
		})
	}
}

// sayNilsson sends text to herr-nilsson.
func sayNilsson(tell func(context.Context, string) error, text string) error {
	cx, cancel := ctx()
	defer cancel()
	return tell(cx, "from tingfinn: "+text)
}

// tellSession drops text in the session's mailbox: its own, or, as ci-watch.sh
// does, its pane's ci- box. A session with neither is not told.
func tellSession(st sessionState, text string) error {
	name := st.Name
	if name == "" {
		if st.Pane == "" {
			return fmt.Errorf("the session has no mailbox")
		}
		name = "ci-" + strings.Map(func(r rune) rune {
			if r == '_' || r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' {
				return r
			}
			return '_'
		}, st.Pane)
		dir := filepath.Join(nilsson.MailRoot(), name)
		for _, d := range []string{"tmp", "new", "cur"} {
			if err := os.MkdirAll(filepath.Join(dir, d), 0o700); err != nil {
				return err
			}
		}
		if err := os.WriteFile(filepath.Join(dir, "pane"), []byte(st.Pane+"\n"), 0o600); err != nil {
			return err
		}
	}
	delivered, err := nilsson.Send(name, "from tingfinn: "+text)
	if err == nil && !delivered {
		err = fmt.Errorf("%s has no mailbox", name)
	}
	return err
}

// mailRunaway sends the session and herr-nilsson their texts.
func mailRunaway(tell func(context.Context, string) error, st sessionState, toSession, toNilsson string) tea.Msg {
	if err := tellSession(st, toSession); err != nil {
		toNilsson += fmt.Sprintf(" (the session could not be told: %s)", oneLine(err.Error()))
	}
	if err := sayNilsson(tell, toNilsson); err != nil {
		return statusMsg{err: err}
	}
	return nil
}

// send mails a warning.
func (m *Model) send(l look, session proc, toSession, toNilsson string) tea.Cmd {
	_, tell := m.nilssonTeller()
	st, _ := l.set.state(session)
	return func() tea.Msg { return mailRunaway(tell, st, toSession, toNilsson) }
}

// stop stops the command w: SIGTERM, then SIGKILL for what is left after
// killGrace. Right before each, the processes and sessions are read again: the
// session must be the one that was warned, and nothing signalled protected. A
// pid is signalled only while it is the process that was seen. What got no
// SIGKILL and still runs was not stopped: the warning stays, to be tried again,
// and herr-nilsson is told. Until the stop's result is in, the place is not
// judged; only this board holds that, so one that quits takes it along.
func (m *Model) stop(pl fillPlace, h holding, w *warning, why string) tea.Cmd {
	delete(m.runs.Warned, pl.key)
	m.runs.Stopped[pl.key] = pl.now.at
	if m.stops == nil {
		m.stops = map[string]time.Time{}
	}
	m.stops[pl.key] = time.Time{}
	// result hands the outcome back: the place is judged again from then on
	result := func(then func(m *Model) tea.Cmd) tea.Msg {
		return applyMsg(func(m *Model) tea.Cmd {
			m.stops[pl.key] = m.now()
			return then(m)
		})
	}
	what := m.filling(pl, h.names)
	_, tell := m.nilssonTeller()
	started, kill, sleep, procs, tree := m.started, m.kill, m.sleep, m.procs, maps.Clone(w.Tree)
	root, states := m.sessionRoot, m.sessionStates
	// what was to be stopped, by pid its start time; SIGKILL reached killed
	aimed, killed := map[int]string{}, map[int]bool{}
	var refused error
	// signal sends sig to what may still be stopped; kept says why nothing may.
	signal := func(sig syscall.Signal) (l look, kept string) {
		l = look{table: procs(), set: readSessionSet(states, root)}
		grow(l.table, w.PID, tree) // and what it started meanwhile
		now := *w
		now.Tree = tree
		free, kept := stoppable(l.table, l.set, &now, h.holders)
		if started(w.Session) != w.SessionStart {
			return l, "of a session that has ended"
		}
		for _, p := range free {
			if started(p.PID) == p.Start {
				aimed[p.PID] = p.Start
				err := kill(p.PID, sig)
				switch {
				case err != nil && !errors.Is(err, syscall.ESRCH):
					refused = err
				case sig == syscall.SIGKILL:
					killed[p.PID] = true
				}
			}
		}
		return l, kept
	}
	return func() tea.Msg {
		l, kept := signal(syscall.SIGTERM)
		if kept != "" {
			return result(func(m *Model) tea.Cmd {
				delete(m.runs.Stopped, pl.key)
				cmd := m.tellKept(pl, l, w, kept)
				m.saveRunaways()
				return cmd
			})
		}
		session := byPID(l.table)[w.Session]
		st, _ := l.set.state(session)
		label := l.set.label(w.Session, w.SessionStart)
		sleep(killGrace)
		last, kept := signal(syscall.SIGKILL)
		running := byPID(last.table) // one that ended and waits to be reaped is not in it
		for pid, start := range aimed {
			if !killed[pid] && running[pid].Start == start && started(pid) == start {
				why := kept
				if why != "" {
					why = "it is " + why
				}
				if refused != nil {
					why = refused.Error()
				}
				return result(func(m *Model) tea.Cmd {
					delete(m.runs.Stopped, pl.key)
					again := *w
					again.Tree = tree
					m.runs.Warned[pl.key] = &again
					cmd := m.tellOnce(pl, l, fmt.Sprintf("`%s` (session %s) fills it, but it could not be stopped: %s", w.Cmd, label, why))
					m.saveRunaways()
					return cmd
				})
			}
		}
		mail := func() tea.Msg {
			return mailRunaway(tell, st,
				fmt.Sprintf("urgent: stopped `%s` and the processes it started: it filled %s, and %s; your code is not the reason it was stopped, the machine was running out of space. Remove what it wrote before you run it again.", w.Cmd, what, why),
				fmt.Sprintf("stopped `%s` (session %s): it filled %s, and %s", w.Cmd, label, what, why))
		}
		return result(func(*Model) tea.Cmd { return mail })
	}
}
