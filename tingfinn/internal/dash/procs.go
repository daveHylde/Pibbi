package dash

// The user's processes as /proc shows them, and the sessions among them.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// proc is one process of the user's. Cwd and Files (its open files) are the
// paths it works on.
type proc struct {
	PID, PPID, PGRP, SID int
	Start                string // startedAt
	Comm                 string
	Argv                 []string
	Cwd                  string
	Files                []string
}

// userProcs reads the user's processes. Another user's, and one that is gone or
// cannot be read, are left out; so is every one where there is no /proc.
func userProcs() []proc { return procsIn("/proc") }

// procsIn is userProcs of the /proc at root.
func procsIn(root string) []proc {
	entries, _ := os.ReadDir(root)
	var out []proc
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		dir := root + "/" + e.Name()
		info, err := os.Stat(dir)
		if err != nil {
			continue
		}
		if s, ok := info.Sys().(*syscall.Stat_t); !ok || int(s.Uid) != os.Getuid() {
			continue
		}
		stat, err := os.ReadFile(dir + "/stat")
		if err != nil {
			continue // coverage-ignore: it ended between the two reads
		} // coverage-ignore: closes the branch above
		// `pid (comm) state ppid pgrp session …`, where comm may hold spaces and parentheses.
		i, j := strings.IndexByte(string(stat), '('), strings.LastIndexByte(string(stat), ')')
		f := strings.Fields(string(stat)[j+1:])
		if i < 0 || j < i || len(f) < 20 || f[0] == "Z" {
			continue
		}
		p := proc{PID: pid, Comm: string(stat)[i+1 : j], Start: f[19]}
		p.PPID, _ = strconv.Atoi(f[1])
		p.PGRP, _ = strconv.Atoi(f[2])
		p.SID, _ = strconv.Atoi(f[3])
		if b, err := os.ReadFile(dir + "/cmdline"); err == nil && len(b) > 0 {
			p.Argv = strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
		}
		p.Cwd, _ = os.Readlink(dir + "/cwd")
		fds, _ := os.ReadDir(dir + "/fd")
		for _, fd := range fds {
			if to, err := os.Readlink(dir + "/fd/" + fd.Name()); err == nil && strings.HasPrefix(to, "/") {
				p.Files = append(p.Files, to)
			}
		}
		out = append(out, p)
	}
	return out
}

// under is the name of the entry of dir that path is, or is inside; "" = neither.
func under(dir, path string) string {
	rest, ok := strings.CutPrefix(strings.TrimSuffix(path, " (deleted)"), strings.TrimSuffix(dir, "/")+"/")
	if !ok {
		return ""
	}
	name, _, _ := strings.Cut(rest, "/")
	return name
}

// holds are the entries of dir that p holds a file open in or works in.
func (p proc) holds(dir string) []string {
	var out []string
	for _, path := range append([]string{p.Cwd}, p.Files...) {
		if name := under(dir, path); name != "" {
			out = append(out, name)
		}
	}
	return out
}

// sessionState is what a session publishes of itself (extensions/session-state.ts).
type sessionState struct {
	PID     int    `json:"pid"`
	Started string `json:"started"`
	Name    string `json:"name"`
	Pane    string `json:"pane"`
}

// sessionSet is what is known of the sessions: their state files and their
// temp folders' owner records.
type sessionSet struct {
	states  map[int]sessionState
	folders []sessionTmp
}

// readSessionSet reads the state files in states and the owner records of the
// session folders in root.
func readSessionSet(states, root string) sessionSet {
	s := sessionSet{states: map[int]sessionState{}}
	if root != "" {
		s.folders = sessionTmps(root)
	}
	files, _ := filepath.Glob(filepath.Join(states, "*.json"))
	for _, f := range files {
		var st sessionState
		if b, err := os.ReadFile(f); err == nil && json.Unmarshal(b, &st) == nil {
			s.states[st.PID] = st
		}
	}
	return s
}

// state is p's state file, when it is p's and not an earlier process's.
func (s sessionSet) state(p proc) (sessionState, bool) {
	st, ok := s.states[p.PID]
	return st, ok && st.Started == p.Start
}

// isPi reports whether p is a session's process.
func (s sessionSet) isPi(p proc) bool {
	if _, ok := s.state(p); ok || p.Comm == "pi" {
		return true
	}
	for _, f := range s.folders {
		if f.PID == p.PID && f.Started == p.Start {
			return true
		}
	}
	return false
}

// label names the session of pid, started at start.
func (s sessionSet) label(pid int, start string) string {
	if st, ok := s.states[pid]; ok && st.Started == start && st.Name != "" {
		return st.Name
	}
	for _, f := range s.folders {
		if f.PID == pid && f.Started == start && f.Session != "" {
			return f.Session
		}
	}
	return fmt.Sprintf("pid %d", pid)
}

// byPID indexes a process table.
func byPID(table []proc) map[int]proc {
	m := make(map[int]proc, len(table))
	for _, p := range table {
		m[p.PID] = p
	}
	return m
}

// sessionOf is p's session process: p itself or its nearest ancestor that is one.
func (s sessionSet) sessionOf(all map[int]proc, p proc) (proc, bool) {
	for seen := map[int]bool{}; !seen[p.PID]; {
		seen[p.PID] = true
		if s.isPi(p) {
			return p, true
		}
		next, ok := all[p.PPID]
		if !ok {
			break
		}
		p = next
	}
	return proc{}, false
}
