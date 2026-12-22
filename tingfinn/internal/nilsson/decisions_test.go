package nilsson

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEditDecisionsFailsWithoutWriting(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	none := func(Fields) error { return nil }
	path := filepath.Join(t.TempDir(), "o_r.decisions.json")
	fails := func(path, why string, edit func(Fields) error) {
		t.Helper()
		if err := EditDecisions(path, "o/r", now, edit); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("err = %v, want %q", err, why)
		}
	}
	put := func(s string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	fails("", "--decisions", none)
	fails(filepath.Join(path, "no", "dir"), "no such file", none)
	fails(t.TempDir()+"/", "is a directory", none)
	put("{")
	fails(path, "o_r.decisions.json", none)
	put(`{"version":2}`)
	fails(path, "schema version 2", none)
	put(`{"version":1}`)
	fails(path, "refused", func(Fields) error { return errors.New("refused") })
	if err := os.Mkdir(path+".tmp", 0o755); err != nil {
		t.Fatal(err)
	}
	fails(path, "is a directory", none)
	if b, _ := os.ReadFile(path); string(b) != `{"version":1}` {
		t.Errorf("file changed: %s", b)
	}
	dir := filepath.Join(t.TempDir(), "d.json")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	fails(dir, "is a directory", none)
}

func TestTabLabelDropsTheTabNumber(t *testing.T) {
	if got := TabLabel("[2] kid-a"); got != "kid-a" {
		t.Errorf("TabLabel = %q", got)
	}
}
