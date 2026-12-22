package nilsson

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// Fields is the decisions file as its writers rewrite it: every field as it
// stands, so one this build does not know survives.
type Fields = map[string]json.RawMessage

// Raw is v as it goes into the decisions file, its <, > and & left as typed.
func Raw(v any) json.RawMessage {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	_ = e.Encode(v) // only strings, numbers, times and raw JSON
	return bytes.TrimSpace(b.Bytes())
}

// EditDecisions runs edit on the decisions file at path and writes it back with
// a new updated_at, holding its lock (an flock on <path>.lock, taken by every
// writer) from the read to the write. The write is whole (temp file, then
// rename). A file not written yet starts with the version and repo; an edit that
// fails writes nothing.
func EditDecisions(path, repo string, now time.Time, edit func(Fields) error) error {
	if path == "" {
		return errors.New("no decisions file: start tingfinn with --decisions")
	}
	return locked(path, func() error { return editDecisions(path, repo, now, edit) })
}

// locked runs do holding an flock on <path>.lock.
func locked(path string, do func() error) error {
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return err
	}
	defer lock.Close() // releases the lock
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return fmt.Errorf("lock %s: %w", filepath.Base(path), err) // coverage-ignore: flock on an open file does not fail
	} // coverage-ignore: flock on an open file does not fail
	return do()
}

// writeWhole replaces path with b: temp file, then rename.
func writeWhole(path string, b []byte, mode os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, mode); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func editDecisions(path, repo string, now time.Time, edit func(Fields) error) error {
	f := Fields{}
	b, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		f["version"], f["repo"] = Raw(Version), Raw(repo)
	case err != nil:
		return err
	default:
		if err := json.Unmarshal(b, &f); err != nil {
			return fmt.Errorf("%s: %w", filepath.Base(path), err)
		}
		var v int
		if json.Unmarshal(f["version"], &v); v != Version {
			return fmt.Errorf("%s: schema version %d, tingfinn reads %d", filepath.Base(path), v, Version)
		}
	}
	if err := edit(f); err != nil {
		return err
	}
	f["updated_at"] = Raw(now.UTC().Truncate(time.Second))
	var out bytes.Buffer
	if err := json.Indent(&out, Raw(f), "", "  "); err != nil {
		return err // coverage-ignore: Raw's output is JSON
	} // coverage-ignore: Raw's output is JSON
	out.WriteByte('\n')
	return writeWhole(path, out.Bytes(), 0o644)
}
