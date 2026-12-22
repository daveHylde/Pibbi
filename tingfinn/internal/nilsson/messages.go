package nilsson

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// The messages file: what the user wrote to herr-nilsson on the board and his
// replies. The board and the reply command both write it.

const (
	// MaxMessages bounds the file: past it the oldest answered message goes,
	// else the oldest.
	MaxMessages = 50
	// MessageKept is how long after its reply a message stays on the board.
	MessageKept = 24 * time.Hour
)

// Target is the board row a message is about, fixed when it is written; the
// zero Target is a general message.
type Target struct {
	Ref     string `json:"ref,omitempty"`  // the row as the message names it
	Wait    string `json:"wait,omitempty"` // a waiting item's text
	Machine string `json:"machine,omitempty"`
	Tab     string `json:"tab,omitempty"`
	Agent   string `json:"agent,omitempty"`
	PR      int    `json:"pr,omitempty"`
	Issue   int    `json:"issue,omitempty"`
}

// Message is one board message and its reply.
type Message struct {
	ID     int       `json:"id"`
	At     time.Time `json:"at"`
	Text   string    `json:"text"`
	Target Target    `json:"target,omitzero"`
	// Sent: it reached herr-nilsson's inbox. Stored before the send, so false
	// after a restart means the board died in between.
	Sent      bool      `json:"sent,omitempty"`
	Reply     string    `json:"reply,omitempty"`
	RepliedAt time.Time `json:"replied_at,omitzero"`
}

// Messages is the messages file.
type Messages struct {
	Version int       `json:"version"`
	Last    int       `json:"last"` // the last id given: none is used twice
	Items   []Message `json:"items"`
}

// Add appends msg under the next id and returns it.
func (s *Messages) Add(msg Message) int {
	s.Last++
	msg.ID = s.Last
	s.Items = append(s.Items, msg)
	return msg.ID
}

// Expired reports whether msg was answered MessageKept or longer before now.
func (msg Message) Expired(now time.Time) bool {
	return !msg.RepliedAt.IsZero() && now.Sub(msg.RepliedAt) >= MessageKept
}

func (s *Messages) prune(now time.Time) {
	s.Items = slices.DeleteFunc(s.Items, func(msg Message) bool { return msg.Expired(now) })
	for len(s.Items) > MaxMessages {
		i := max(0, slices.IndexFunc(s.Items, func(msg Message) bool { return !msg.RepliedAt.IsZero() }))
		s.Items = slices.Delete(s.Items, i, i+1)
	}
}

// LoadMessages reads the messages file; one not written yet is empty.
func LoadMessages(path string) (Messages, error) {
	s := Messages{Version: Version}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err == nil {
		s.Version = 0
		err = json.Unmarshal(b, &s)
	}
	if err == nil && s.Version != Version {
		err = fmt.Errorf("schema version %d, tingfinn reads %d", s.Version, Version)
	}
	if err != nil {
		return Messages{Version: Version}, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	return s, nil
}

// EditMessages runs edit on the messages file at path and writes it back whole,
// pruned, under its lock. An edit that fails writes nothing.
func EditMessages(path string, now time.Time, edit func(*Messages) error) error {
	return locked(path, func() error {
		s, err := LoadMessages(path)
		if err != nil {
			return err
		}
		if err := edit(&s); err != nil {
			return err
		}
		s.prune(now)
		return writeWhole(path, append(Raw(s), '\n'), 0o600)
	})
}
