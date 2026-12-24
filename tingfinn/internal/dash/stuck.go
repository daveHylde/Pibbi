package dash

import (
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

// The watch's limits for a session, starting values chosen by judgement: how
// long it may work with no progress, sit idle with an open PR, wait for an
// answer to its decide: and, not working, leave its mail unread.
const (
	stuckAfter     = 15 * time.Minute
	idlePRAfter    = 10 * time.Minute
	undecidedAfter = 10 * time.Minute
	unreadAfter    = 5 * time.Minute
)

// sessionKinds are the problems a session can have, the start of their keys.
var sessionKinds = []string{"stopped", "undecided", "stuck", "idle", "unread"}

func sessionProblem(kind, session string) string { return "session\x00" + session + "\x00" + kind }

// sessionMachine is the machine of the session with that key.
func sessionMachine(key string) string {
	mc, _, _ := strings.Cut(key, "/")
	return mc
}

// unseen reports whether r could not list machine mc's sessions.
func unseen(r sessions.Round, mc string) bool {
	return r.Down[mc] != "" || mc != "" && r.Down["machines"] != ""
}

// logs is how far each session's log was read, for the next read to go on from.
func (w *watch) logs() map[string]sessions.Log {
	out := make(map[string]sessions.Log, len(w.sessions))
	for key, s := range w.sessions {
		out[key] = s.Log
	}
	return out
}

// observe takes in a round read at at: each session's state and progress.
func (m *Model) observe(r sessions.Round, at time.Time) {
	w, ps := &m.watch, m.prSet()
	w.round, w.noLogs = r, r.NoLogs
	seen := map[string]bool{}
	for _, s := range r.Sessions {
		key := s.Key()
		seen[key] = true
		state := s.Status
		if state == "done" { // idle, and nobody looked at its tab yet
			state = "idle"
		}
		o, known := w.sessions[key]
		if !known {
			o = &watched{State: state, StateAt: at, Head: s.Head}
			w.sessions[key] = o
		}
		if o.State != state {
			o.State, o.StateAt = state, at
		}
		if state == "working" {
			o.Worked = at
		}
		o.Log = s.Log
		if s.Log.Progress.After(o.Progress) {
			o.Progress = s.Log.Progress
		}
		if s.Head != "" && s.Head != o.Head {
			if o.Head != "" {
				o.Progress = at
			}
			o.Head = s.Head
		}
		if mark := prsMark(ps, m.sessionPRs(ps, s)); mark != "" && mark != o.PR {
			if o.PR != "" {
				o.Progress = at
			}
			o.PR = mark
		}
		if o.Progress.IsZero() {
			o.Progress = at
		}
		if r.NoLogs[s.Machine] == "" { // the mailboxes are read with the logs
			o.Unread = s.Unread
		}
	}
	for key := range w.sessions {
		if !seen[key] && !unseen(r, sessionMachine(key)) {
			delete(w.sessions, key)
		}
	}
}

// sessionPR is the PR s works on; 0 = none known.
func sessionPR(ps *prSet, s sessions.Session) int {
	if s.Kid != nil && s.Kid.PR != 0 {
		return s.Kid.PR
	}
	if n := ps.forBranch(s.Branch); n != 0 {
		return n
	}
	return tabPR(ps, s.Tab, s.Kid)
}

// prMark is what of PR n's state counts as progress when it changes; "" while
// the open PRs were not read.
func prMark(ps *prSet, n int) string {
	if !ps.read {
		return ""
	}
	p, ok := ps.open(n)
	if !ok {
		return "none"
	}
	return fmt.Sprintf("#%d %t %s %s %t %d %v", n, p.IsDraft, p.ReviewDecision, p.ChecksState, p.AutoMerge, p.OpenThreads, p.Labels)
}

// prsMark is prMark of each of a session's open PRs: a change of any is progress.
func prsMark(ps *prSet, prs []gh.OpenPR) string {
	if len(prs) == 0 {
		return prMark(ps, 0)
	}
	marks := make([]string, len(prs))
	for i, p := range prs {
		marks[i] = prMark(ps, p.Number)
	}
	slices.Sort(marks)
	return strings.Join(marks, "; ")
}

// prsOpen names each PR with its state.
func prsOpen(prs []gh.OpenPR) string {
	names := make([]string, len(prs))
	for i, p := range prs {
		state, _ := prCellState(p, false)
		names[i] = fmt.Sprintf("PR #%d open (%s)", p.Number, state)
	}
	return strings.Join(names, ", ")
}

// judgeSessions raises each session's problems as of the last read, after the
// fix code can make (fix.go). waiting: a session waits out a usage limit.
func (m *Model) judgeSessions(r *round, d *nilsson.Doc, ps *prSet, cmds *[]tea.Cmd) (waiting bool) {
	w, at := r.w, r.w.readAt
	parked, paused := parkedIssues(d, ps), m.paused()
	for key := range w.sessions {
		if mc := sessionMachine(key); unseen(w.round, mc) || w.round.NoLogs[mc] != "" {
			for _, kind := range sessionKinds {
				r.keep(sessionProblem(kind, key))
			}
		}
	}
	for _, s := range w.round.Sessions {
		o := w.sessions[s.Key()]
		if o == nil || w.round.NoLogs[s.Machine] != "" ||
			d.IsYours(sessionTab(s)) {
			continue
		}
		self := strings.EqualFold(s.Name, m.nilssonAgent())
		_, aside := m.parked(s.Machine, s.Name)
		who := fmt.Sprintf("%s in tab %q%s", s.Who(), s.Tab, onMachine(s.Machine))
		raise := func(kind, format string, args ...any) {
			key, text := sessionProblem(kind, s.Key()), fmt.Sprintf(format, args...)
			if self { // herr-nilsson cannot be told of its own: the board shows it
				r.show(key, text)
			} else {
				r.raise(key, text)
			}
			r.about(key, about{Machine: s.Machine, Session: s.Name, Pane: s.Pane, Tab: s.TabID, PR: sessionPR(ps, s)})
		}
		log, tried := s.Log, ""
		stopped := s.LogRead && log.Error != "" && o.State == "idle"
		fixable := self || orgs(s)
		if stopped && fixable && !aside {
			var held bool
			if held, tried = m.awaitReset(r, s, o, paused, cmds); held {
				waiting = true // nobody hears of it, its unread mail neither
				continue
			}
		}
		// A working session takes its mail when its run ends: the limit runs from when it could have read it.
		since := s.Unread
		if o.Worked.After(since) {
			since = o.Worked
		}
		if !s.Unread.IsZero() && o.State != "working" && at.Sub(since) >= unreadAfter && !o.Judged.awaits(s.Unread, r.now) {
			raise("unread", "unread mail for %s: the oldest for %d min", who, mins(at.Sub(s.Unread)))
		}
		if stopped {
			raise("stopped", "stopped %s: on the error %q, %d min ago%s", who, log.Error, mins(at.Sub(log.ErrorAt)), tried)
			continue
		}
		// Each open PR is judged: one that waits rightly or is asked about does not
		// excuse another. With none, the session is judged by the PR it last had.
		prs, pr := m.sessionPRs(ps, s), sessionPR(ps, s)
		excused := func(n int) bool { return onWaiting(d, ps, s, n) || waitsRightly(ps, s, n, parked) }
		var todo []gh.OpenPR
		listed := onWaiting(d, ps, s, pr)
		for _, p := range prs {
			listed = listed || onWaiting(d, ps, s, p.Number)
			if !excused(p.Number) {
				todo = append(todo, p)
			}
		}
		asks := s.LogRead && log.Decide != "" && !self
		if asks && !listed && at.Sub(log.DecideAt) >= undecidedAfter {
			raise("undecided", "undecided %s: %q unanswered for %d min", who, log.Decide, mins(at.Sub(log.DecideAt)))
		}
		if log.OwnWork(at) || len(prs) == 0 && excused(pr) || len(prs) > 0 && len(todo) == 0 {
			continue
		}
		switch {
		case o.State == "working" && s.LogRead:
			if !ps.read && m.ov.prsErr == "" { // still loading: it may wait on CI
				r.keep(sessionProblem("stuck", s.Key()))
			} else if quiet := at.Sub(o.Progress); quiet >= stuckAfter {
				last := ""
				if log.Tool != "" {
					last = fmt.Sprintf("; last tool call %d min ago: %s", mins(at.Sub(log.ToolAt)), log.Tool)
				}
				said := ""
				if !self { // his own shows on the board and bothers nobody: no call
					var held bool
					if held, said = m.judged(r, s, o, prs, quiet, paused, cmds); held {
						r.keep(sessionProblem("stuck", s.Key()))
						continue
					}
				}
				raise("stuck", "stuck %s: working, but no progress for %d min%s%s%s", who, mins(quiet), last, log.Waits(at), said)
			}
		case o.State == "idle" && !asks && !self && !aside:
			if !ps.read {
				r.keep(sessionProblem("idle", s.Key()))
			} else if idle := at.Sub(o.StateAt); len(todo) > 0 && idle >= idlePRAfter {
				if fixable && !paused {
					var asked bool
					if asked, tried = m.askNext(r, s, o, prsMark(ps, prs), fmt.Sprintf(askMessage, mins(idle), prsOpen(todo), m.nilssonAgent()), cmds); asked {
						continue
					}
				}
				raise("idle", "idle %s: for %d min with %s%s%s", who, mins(idle), prsOpen(todo), log.Waits(at), tried)
			}
		}
	}
	return waiting
}

// waitsRightly reports whether s waits for something that comes by itself or
// is put off: CI, the merge queue, a hold, a merge order, a human's
// verification or an upcoming item.
func waitsRightly(ps *prSet, s sessions.Session, pr int, parked map[int]bool) bool {
	refs, _ := labelTitle(s.Tab, s.Kid)
	if parked[firstNum(refs)] || s.Kid != nil && parked[s.Kid.Issue] {
		return true
	}
	p, open := ps.open(pr)
	return open && (p.ChecksState == "pending" || ps.queued[pr] || p.HasLabel(gh.NeedsHuman) ||
		ps.noted[pr] != "" || s.Log.Held(pr))
}

// sessionTab is s's tab, as far as a recorded name can name it.
func sessionTab(s sessions.Session) nilsson.Tab {
	return nilsson.Tab{ID: s.TabID, Label: s.Tab, Agents: []string{s.Name}}
}

// onWaiting reports whether a Waiting on you row is about s: its tab, PR or issue.
func onWaiting(d *nilsson.Doc, ps *prSet, s sessions.Session, pr int) bool {
	refs, _ := labelTitle(s.Tab, s.Kid)
	issue := firstNum(refs)
	tab := sessionTab(s)
	return slices.ContainsFunc(d.Waiting, func(w nilsson.Waiting) bool {
		n := waitIssue(d, ps, w)
		return w.PR != 0 && w.PR == pr || n != 0 && (n == issue || s.Kid != nil && n == s.Kid.Issue) ||
			w.Tab != "" && w.Machine == s.Machine && tab.Named(w.Tab)
	})
}

func onMachine(mc string) string {
	if mc == "" {
		return ""
	}
	return " on " + mc
}

// tabKey is the ledger's key for a tab's row in state own.
func tabKey(row string, own tabOwn) string { return row + "\x00" + strconv.Itoa(int(own)) }
