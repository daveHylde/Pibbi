package dash

// The sessions' temp folders on disk, as docs/session-temp-folders.md describes
// them.

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// sessionTmp is one session folder. Session, PID and Started are its owner
// record; empty when it has none that can be read.
type sessionTmp struct {
	Path    string `json:"-"`
	Session string `json:"session"`
	PID     int    `json:"pid"`
	Started string `json:"started"`
}

// sessionTmpRoot holds the session folders, sharedCaches the tool caches all
// sessions use; both are under cache, the user's cache directory.
func sessionTmpRoot(cache string) string { return filepath.Join(cache, "pibbi", "tmp") }
func sharedCaches(cache string) string   { return filepath.Join(cache, "pibbi", "shared") }

// readSessionTmp reads folder's owner record.
func readSessionTmp(folder string) sessionTmp {
	s := sessionTmp{}
	b, err := os.ReadFile(filepath.Join(folder, ".owner.json"))
	if err != nil || json.Unmarshal(b, &s) != nil {
		s = sessionTmp{}
	}
	s.Path = folder
	return s
}

// sessionTmps are the session folders in root; none when there is no root.
func sessionTmps(root string) []sessionTmp {
	entries, _ := os.ReadDir(root)
	var out []sessionTmp
	for _, e := range entries {
		if e.IsDir() {
			out = append(out, readSessionTmp(filepath.Join(root, e.Name())))
		}
	}
	return out
}

// ended reports whether the session's process is gone. known is false when that
// cannot be told: no owner record, or no /proc to read processes from.
func (s sessionTmp) ended() (ended, known bool) {
	if s.PID <= 0 || s.Started == "" || startedAt(os.Getpid()) == "" {
		return false, false
	}
	return startedAt(s.PID) != s.Started, true
}
