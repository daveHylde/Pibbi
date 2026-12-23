package nilsson

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"time"
)

// The applied records of a repo: that an issue's change was carried out on a
// live system, in one stage. They are <owner_repo>.applied.jsonl beside the
// decisions file, one JSON object per line:
//
//	{"issue":7,"stage":"prod","time":"2026-12-22T12:00:00Z","source":"by hand"}
//
// issue is the issue's number, stage "staging" or "prod", time RFC 3339 and
// source who wrote it: a wizard's slug, or "by hand" (`tingfinn applied add`).
// Records are only added: a writer appends its whole line, newline included, in
// one write to the file opened for appending, so two at once keep both without a
// lock. A reader skips a line it cannot read and a field it does not know.

// Applied is one applied record.
type Applied struct {
	Issue  int       `json:"issue"`
	Stage  string    `json:"stage"`
	Time   time.Time `json:"time"`
	Source string    `json:"source"`
}

// The stages an issue can be applied in.
const (
	Staging = "staging"
	Prod    = "prod"
)

// AddApplied appends a to the applied records at path.
func AddApplied(path string, a Applied) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	_, err = f.Write(append(Raw(a), '\n'))
	return errors.Join(err, f.Close())
}

// LoadApplied reads the applied records at path; no file (or path) has none.
func LoadApplied(path string) ([]Applied, error) {
	if path == "" {
		return nil, nil
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []Applied
	for _, l := range bytes.Split(b, []byte("\n")) {
		var a Applied
		if json.Unmarshal(l, &a) == nil {
			out = append(out, a)
		}
	}
	return out, nil
}
