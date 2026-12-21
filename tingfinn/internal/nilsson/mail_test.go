package nilsson

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMailRoot(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", "/s")
	if got := MailRoot(); got != "/s/herr-nilsson/mail" {
		t.Fatalf("MailRoot = %q", got)
	}
	t.Setenv("XDG_STATE_HOME", "")
	t.Setenv("HOME", "/h")
	if got := MailRoot(); got != "/h/.local/state/herr-nilsson/mail" {
		t.Fatalf("MailRoot without XDG_STATE_HOME = %q", got)
	}
}

func TestDispatchLog(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", "/s")
	if got := DispatchLog("daveHylde/Pibbi"); got != "/s/herr-nilsson/dispatch/herr-nilsson-pibbi.log" {
		t.Fatalf("DispatchLog = %q, want it beside dispatch.sh's own state", got)
	}
}

func TestSend(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	if ok, err := Send("herr-nilsson-r", "hi"); ok || err != nil {
		t.Fatalf("unclaimed mailbox: delivered=%v err=%v, want a fallback", ok, err)
	}
	dir := filepath.Join(MailRoot(), "herr-nilsson-r")
	for _, d := range []string{"tmp", "new", "cur"} {
		if err := os.MkdirAll(filepath.Join(dir, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	os.WriteFile(filepath.Join(dir, "pane"), []byte("w1:p1\n"), 0o644)
	if ok, err := Send("herr-nilsson-r", "user: enqueue #4"); !ok || err != nil {
		t.Fatalf("claimed mailbox: delivered=%v err=%v", ok, err)
	}
	got, _ := filepath.Glob(filepath.Join(dir, "new", "*.msg"))
	if len(got) != 1 {
		t.Fatalf("new/ holds %v", got)
	}
	if b, _ := os.ReadFile(got[0]); string(b) != "user: enqueue #4" {
		t.Fatalf("message = %q", b)
	}
	if left, _ := os.ReadDir(filepath.Join(dir, "tmp")); len(left) != 0 {
		t.Fatalf("tmp/ not emptied: %v", left)
	}
	os.RemoveAll(filepath.Join(dir, "new"))
	if ok, err := Send("herr-nilsson-r", "x"); ok || err == nil {
		t.Fatalf("broken mailbox: delivered=%v err=%v, want an error", ok, err)
	}
	os.RemoveAll(filepath.Join(dir, "tmp"))
	if ok, err := Send("herr-nilsson-r", "x"); ok || err == nil {
		t.Fatalf("no tmp/: delivered=%v err=%v, want an error", ok, err)
	}
}
