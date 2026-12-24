package dash

import (
	"os"
	"path/filepath"
	"testing"
)

// A made-up /proc: its entries are the test's own, so they count as the user's.
func TestProcsLeavesOutTheGoneTheEndedAndTheCutOff(t *testing.T) {
	root := t.TempDir()
	stat := func(pid, line string) {
		if err := os.MkdirAll(filepath.Join(root, pid), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, pid, "stat"), []byte(line), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const rest = " 1 2 3 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 4711 0"
	stat("10", "10 (runs) S"+rest)
	stat("11", "11 (ended) Z"+rest)
	stat("12", "12 (cut) S 1 2 3")
	stat("13", "13 runs S"+rest)
	// listed, and gone when it is looked at
	if err := os.Symlink(filepath.Join(root, "removed"), filepath.Join(root, "14")); err != nil {
		t.Fatal(err)
	}

	got := procsIn(root)
	if len(got) != 1 || got[0].PID != 10 || got[0].Comm != "runs" || got[0].Start != "4711" {
		t.Errorf("got %+v", got)
	}
}
