package dash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
)

// The rollout: what rollout.sh wrote in pibbi/rollout.json when it stopped, and
// the live pi sessions that run another Pibbi than the installed one
// (pibbi/sessions/<pid>.json), each with why it waits. The screen marks them on
// the Priority board (marks.go); the snapshot has its Rollout section.

// rolloutStopped are rollout.json's phases that end a rollout with an error.
var rolloutStopped = []string{"failed", "update-failed", "ci-red", "ci-timeout"}

type rollout struct {
	err    string // why the rollout stopped; "" = it did not
	failed string // the version whose restarts stopped it, which herr-nilsson is mailed about too
	why    string // what failed there, without how to resume it
	old    []oldSession
	// stopped is the sessions the rollout stopped at.
	stopped []oldSession
}

type oldSession struct {
	name, why   string // as the snapshot names it, and why it waits
	agent, pane string // by which the board finds its line
	stopped     string // why the rollout stopped at it; "" = it did not
}

// loadRollout reads both; a file that is missing or unreadable adds nothing.
func loadRollout() (r rollout) {
	var status struct {
		Version  string `json:"version"`
		Phase    string `json:"phase"`
		Error    string `json:"error"`
		Sessions map[string]struct {
			Pane   string `json:"pane"`
			Status string `json:"status"`
			Error  string `json:"error"`
		} `json:"sessions"`
	}
	b, err := os.ReadFile(filepath.Join(stateDir(), "rollout.json"))
	if err == nil && json.Unmarshal(b, &status) == nil && slices.Contains(rolloutStopped, status.Phase) {
		r.err = fmt.Sprintf("rollout of %.7s stopped: %s", status.Version, status.Error)
		for _, name := range slices.Sorted(maps.Keys(status.Sessions)) {
			if s := status.Sessions[name]; s.Status == "failed" {
				r.stopped = append(r.stopped, oldSession{agent: name, pane: s.Pane, stopped: clean1(s.Error)})
			}
		}
		if status.Phase == "failed" {
			var why []string
			for line := range strings.Lines(status.Error) {
				line, _, _ = strings.Cut(line, "resume by hand:")
				why = append(why, strings.TrimRight(line, " .;\n"))
			}
			r.failed, r.why = status.Version, strings.Join(why, "; ")
		}
	}
	files, _ := filepath.Glob(filepath.Join(stateDir(), "sessions", "*.json"))
	for _, f := range files {
		var s struct {
			PID       int      `json:"pid"`
			Started   string   `json:"started"`
			Pane      string   `json:"pane"`
			Name      string   `json:"name"`
			Loaded    string   `json:"loaded"`
			Installed string   `json:"installed"`
			Reasons   []string `json:"reasons"`
		}
		b, err := os.ReadFile(f)
		if err != nil || json.Unmarshal(b, &s) != nil || s.Loaded == "" || s.Installed == "" || s.Loaded == s.Installed ||
			s.Started == "" || startedAt(s.PID) != s.Started {
			continue
		}
		name := s.Name
		if name == "" {
			name = s.Pane
		}
		if name == "" {
			name = "pid " + strconv.Itoa(s.PID)
		}
		why := strings.Join(s.Reasons, "; ")
		if why == "" {
			why = "safe to restart"
			for _, x := range status.Sessions {
				switch {
				case x.Pane != s.Pane || s.Pane == "":
				case x.Error != "":
					why = x.Error
				case x.Status == "restarting":
					why = "restarting"
				}
			}
		}
		old := oldSession{name: name, why: why, agent: s.Name, pane: s.Pane}
		for _, x := range r.stopped {
			if s.Pane != "" && x.pane == s.Pane || s.Name != "" && x.agent == s.Name {
				old.stopped = x.stopped
			}
		}
		r.old = append(r.old, old)
	}
	slices.SortFunc(r.old, func(a, b oldSession) int { return strings.Compare(a.name, b.name) })
	return r
}

// startedAt is when pid's process started (/proc/<pid>/stat's 22nd field), as
// a pid is used again; "" = no such process, or one that cannot be read.
func startedAt(pid int) string {
	started, _ := processStart("/proc", strconv.Itoa(pid))
	return started
}

// processStart is startedAt under proc, telling a process that is gone ("" and
// no error; a zombie is) from one that cannot be read.
func processStart(proc, pid string) (string, error) {
	b, err := os.ReadFile(filepath.Join(proc, pid, "stat"))
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ESRCH) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	// `pid (comm) state …`, where comm may hold spaces and parentheses.
	f := strings.Fields(string(b)[strings.LastIndexByte(string(b), ')')+1:])
	switch {
	case len(f) > 0 && (f[0] == "Z" || f[0] == "X"):
		return "", nil
	case len(f) < 20:
		return "", fmt.Errorf("the stat of process %s is cut off", pid)
	}
	return f[19], nil
}

// rolloutRows is the snapshot's section; nothing to show adds no row.
func (m *Model) rolloutRows(b *ovBuilder) {
	r := m.ov.rollout
	if r.err == "" && len(r.old) == 0 {
		return
	}
	head := "Rollout"
	if len(r.old) > 0 {
		head += " · " + plural(len(r.old), "session") + " on old code"
	}
	b.head(head)
	if r.err != "" {
		b.line("rollout-err", r.err, errSt)
	}
	wide := 0
	for _, s := range r.old {
		wide = min(30, max(wide, ansi.StringWidth(clean1(s.name))))
	}
	for i, s := range r.old {
		name := ansi.Truncate(clean1(s.name), wide, "…")
		line := "  " + name + strings.Repeat(" ", wide-ansi.StringWidth(name)) + "  " + clean1(s.why)
		b.rows = append(b.rows, ovRow{key: fmt.Sprintf("rollout:%d", i), lines: []string{ansi.Truncate(line, max(4, b.w), "…")}})
	}
}

// rolloutPing tells the user that a rollout stopped: once per version, for all
// boards of this machine, which the file beside rollout.json remembers.
func (m *Model) rolloutPing(now time.Time) tea.Cmd {
	r := m.ov.rollout
	if r.failed == "" || m.pings.sending || now.Sub(m.pings.tried) < pingGap {
		return nil
	}
	mark := filepath.Join(stateDir(), "rollout.pinged-"+filepath.Base(r.failed))
	f, err := os.OpenFile(mark, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil
	}
	f.Close()
	m.pings.sending, m.pings.tried = true, now
	h := m.herdr
	title, body := fmt.Sprintf("rollout of %.7s stopped", r.failed), clean1(r.why)
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		err := h.Notify(cx, title, body)
		return applyMsg(func(m *Model) tea.Cmd {
			m.pings.sending = false
			if err != nil {
				os.Remove(mark) // not sent: tried again
				m.setStatus(oneLine(err.Error()), true)
				return nil
			}
			m.setStatus("pinged you: "+title, false)
			return nil
		})
	}
}
