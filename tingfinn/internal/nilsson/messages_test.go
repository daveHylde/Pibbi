package nilsson

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// Two writers at once keep both changes, ids are never reused, and the file is
// bounded: answered messages go first.
func TestEditMessages(t *testing.T) {
	path := filepath.Join(t.TempDir(), "o_r.messages.json")
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	add := func() {
		if err := EditMessages(path, now, func(s *Messages) error { s.Add(Message{At: now, Text: "q"}); return nil }); err != nil {
			t.Error(err)
		}
	}
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() { defer wg.Done(); add() }()
	}
	wg.Wait()
	s, err := LoadMessages(path)
	if err != nil || len(s.Items) != 20 || s.Items[19].ID != 20 {
		t.Fatalf("%d items, %v", len(s.Items), err)
	}
	err = EditMessages(path, now, func(s *Messages) error {
		s.Items[5].Reply, s.Items[5].RepliedAt = "a", now
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for range MaxMessages - 19 {
		add()
	}
	s, _ = LoadMessages(path)
	if len(s.Items) != MaxMessages || s.Items[0].ID != 1 || s.Items[5].ID != 7 {
		t.Errorf("%d items, first %d, sixth %d: the answered one goes first", len(s.Items), s.Items[0].ID, s.Items[5].ID)
	}
	add()
	if s, _ = LoadMessages(path); len(s.Items) != MaxMessages || s.Items[0].ID != 2 || s.Items[MaxMessages-1].ID != MaxMessages+2 {
		t.Errorf("first %d, last %d: then the oldest", s.Items[0].ID, s.Items[len(s.Items)-1].ID)
	}
}

func TestLoadMessages(t *testing.T) {
	dir := t.TempDir()
	if s, err := LoadMessages(filepath.Join(dir, "none.json")); err != nil || len(s.Items) != 0 {
		t.Errorf("missing file: %v %v", s, err)
	}
	for name, body := range map[string]string{"bad.json": "{", "new.json": `{"version":9}`} {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := EditMessages(p, time.Now(), func(*Messages) error { return nil }); err == nil {
			t.Errorf("%s was rewritten", name)
		}
	}
}

// A change that fails writes nothing; a file that cannot be replaced is reported.
func TestEditMessagesWriteFails(t *testing.T) {
	path := filepath.Join(t.TempDir(), "o_r.messages.json")
	no := errors.New("no")
	if err := EditMessages(path, time.Now(), func(*Messages) error { return no }); err != no || Stamp(path) != "" {
		t.Errorf("failed change: %v, written %q", err, Stamp(path))
	}
	if err := os.Mkdir(path+".tmp", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := EditMessages(path, time.Now(), func(*Messages) error { return nil }); err == nil {
		t.Error("no error")
	}
}
