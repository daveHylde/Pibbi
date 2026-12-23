package dash

// The sessions' temp folders on disk, as docs/session-temp-folders.md describes
// them.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
)

// sessionTmp is one session folder. Session, PID and Started are its owner
// record; empty when it has none that can be read, and err says why: it is
// fs.ErrNotExist only when there is no record.
type sessionTmp struct {
	Path    string `json:"-"`
	Session string `json:"session"`
	PID     int    `json:"pid"`
	Started string `json:"started"`
	err     error
}

// sessionTmpRoot holds the session folders, sharedCaches the tool caches all
// sessions use; both are under cache, the user's cache directory.
func sessionTmpRoot(cache string) string { return filepath.Join(cache, "pibbi", "tmp") }
func sharedCaches(cache string) string   { return filepath.Join(cache, "pibbi", "shared") }

// readSessionTmp reads folder's owner record.
func readSessionTmp(folder string) sessionTmp {
	s := sessionTmp{}
	err := s.read(filepath.Join(folder, ".owner.json"))
	if err != nil {
		s = sessionTmp{}
		if !errors.Is(err, fs.ErrNotExist) {
			err = fmt.Errorf("its owner record cannot be read: %w", err)
		}
	}
	s.Path, s.err = folder, err
	return s
}

// read fills s from the record at path, which is no link.
func (s *sessionTmp) read(path string) error {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 1<<16))
	if err != nil {
		return err // coverage-ignore: a record that opens and then fails to read
	} // coverage-ignore: closes the branch above
	if err := json.Unmarshal(b, s); err != nil {
		return err
	}
	if s.PID <= 0 || s.Started == "" {
		return errors.New("it names no process")
	}
	return nil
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
// cannot be told: no owner record, or one or a process that cannot be read.
func (s sessionTmp) ended() (ended, known bool) {
	ended, err := s.check("/proc")
	return ended, err == nil
}

// check is ended by what proc says, with why it cannot be told.
func (s sessionTmp) check(proc string) (ended bool, err error) {
	if s.err != nil {
		return false, s.err
	}
	// without this process in it, proc says nothing about any other; no error of
	// proc's is wrapped, as none may read as "no record"
	if self, _ := processStart(proc, "self"); self == "" {
		return false, errors.New("its process cannot be read: nor can this one")
	}
	started, err := processStart(proc, strconv.Itoa(s.PID))
	if err != nil {
		return false, fmt.Errorf("its process cannot be read: %v", err)
	}
	return started != s.Started, nil
}
