package nilsson

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"testing"
)

func TestOrdersPath(t *testing.T) {
	if got := OrdersPath("/x/o_r.decisions.json"); got != "/x/o_r.orders.md" {
		t.Errorf("OrdersPath = %q", got)
	}
	if got := OrdersPath("/x/other.json"); got != "" {
		t.Errorf("OrdersPath of another name = %q", got)
	}
}

func TestLoadHolds(t *testing.T) {
	holds, err := LoadHolds(write(t, "o.md", "# Orders\n- hold: infra/ wait for the release\n- merge fast\n* hold: until noon\r\n"))
	if err != nil || len(holds) != 2 || holds[0].Reason != "wait for the release" || holds[1].Reason != "until noon" {
		t.Fatalf("holds = %+v, %v", holds, err)
	}
	for _, p := range []string{"", filepath.Join(t.TempDir(), "none.md")} {
		if h, err := LoadHolds(p); h != nil || err != nil {
			t.Errorf("LoadHolds(%q) = %v, %v", p, h, err)
		}
	}
	if _, err := LoadHolds(t.TempDir()); err == nil {
		t.Error("an unreadable file is no error")
	}
}

// The board must show a PR as held exactly when ready-gate.sh holds it, so each
// case is asked of the gate's own held_by too.
func TestHoldCoversAsTheGate(t *testing.T) {
	gate, err := os.ReadFile("../../../skills/pibbi/merge-train/ready-gate.sh")
	if err != nil {
		t.Fatal(err)
	}
	heldBy := regexp.MustCompile(`(?ms)^held_by\(\) \{.*?^\}`).Find(gate)
	if heldBy == nil {
		t.Fatal("ready-gate.sh has no held_by")
	}
	for _, c := range []struct {
		hold, file string
		want       bool
	}{
		{"infra/ the release", "infra/a/b.tf", true},
		{"infra/ the release", "src/infra/b.tf", false},
		{"`src/*.go`, ./docs: reason", "docs/x.md", true},
		{"src/*.go reason", "src/deep/x.go", true},
		{"**/package.json reason", "package.json", true},
		{"**/package.json reason", "a/b/package.json", true},
		{"go.mod reason", "go.mod", true},
		{"go.mod reason", "goxmod", false},
		{"app/[slug]/(auth) reason", "app/[slug]/(auth)/p.tsx", true},
		{"a?/x reason", "ab/x", true},
		{"{a,b}/x reason", "c", true},
		{"/ reason", "c", true},
		{"no app changes until noon", "c", true},
		{"", "c", true},
	} {
		if got := parseHold(c.hold).Covers([]string{c.file}); got != c.want {
			t.Errorf("hold %q covers %q = %v, want %v", c.hold, c.file, got, c.want)
		}
		err := exec.Command("bash", "-c", string(heldBy)+"\nheld_by \"$1\" \"$2\"", "bash", c.hold, c.file).Run()
		if (err == nil) != c.want {
			t.Errorf("the gate: hold %q covers %q = %v, want %v", c.hold, c.file, err == nil, c.want)
		}
	}
}

func TestLoadSpecHolds(t *testing.T) {
	p := filepath.Join(t.TempDir(), "o_r.orders.md")
	text := "- hold-spec: #8 later, see #14\r\n* hold-spec: 9\n - hold-spec: #10 indented\n- hold: a/* other\n"
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := LoadSpecHolds(p)
	if err != nil || len(got) != 2 || got[8] != "later, see #14" || got[9] == "" {
		t.Errorf("holds = %v, %v", got, err)
	}
	if got, err := LoadSpecHolds(p + ".none"); err != nil || len(got) != 0 {
		t.Errorf("no file: %v, %v", got, err)
	}
	if got, err := LoadSpecHolds(""); err != nil || len(got) != 0 {
		t.Errorf("no path: %v, %v", got, err)
	}
	if _, err := LoadSpecHolds(filepath.Dir(p)); err == nil {
		t.Error("an unreadable file reads as no holds")
	}
}
