package nilsson

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAppliedRecordsAreAppendedAndReadBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "o_r.applied.jsonl")
	for _, p := range []string{"", path} {
		if got, err := LoadApplied(p); err != nil || got != nil {
			t.Fatalf("no file: %v, %v", got, err)
		}
	}
	a := Applied{Issue: 7, Stage: Prod, Time: time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC), Source: "keys"}
	b := a
	b.Stage = Staging
	if err := AddApplied(path, a); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString("torn\n")
	f.Close()
	if err := AddApplied(path, b); err != nil {
		t.Fatal(err)
	}
	if got, err := LoadApplied(path); err != nil || len(got) != 2 || got[0] != a || got[1] != b {
		t.Fatalf("read back %+v, %v", got, err)
	}
	dir := t.TempDir()
	if _, err := LoadApplied(dir); err == nil {
		t.Error("an unreadable file read as empty")
	}
	if err := AddApplied(dir, a); err == nil {
		t.Error("writing to a directory was no error")
	}
}
