package sessions

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// checkout makes a git checkout of repo in dir on branch, with one commit.
func checkout(t *testing.T, dir, repo, branch string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"init", "-q", "-b", branch}, {"remote", "add", "origin", "git@github.com:" + repo + ".git"},
		{"-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-q", "--allow-empty", "-m", "x"}} {
		if out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	return dir
}

func agent(name, pane, status, kind, log, cwd string) string {
	return fmt.Sprintf(`{"name":%q,"pane_id":%q,"tab_id":"t%s","workspace_id":"w9","agent_status":%q,"cwd":%q,"agent_session":{"kind":%q,"value":%q}}`, name, pane, pane, status, cwd, kind, log)
}

type herd struct {
	agents map[string]string // by machine
	down   string
}

func (h herd) run(_ context.Context, args ...string) ([]byte, error) {
	mc := ""
	if args[0] == "--machine" {
		mc, args = args[1], args[2:]
	}
	if mc != "" && mc == h.down {
		return nil, errors.New("unreachable")
	}
	switch strings.Join(args, " ") {
	case "machine list --json":
		return []byte(`[{"label":"Remote","target":"laptop","enabled":true},{"label":"Off","target":"off","enabled":false}]`), nil
	case "agent list":
		return []byte(`{"result":{"agents":[` + h.agents[mc] + `]}}`), nil
	case "tab list":
		return []byte(`{"result":{"tabs":[{"tab_id":"tp1","label":"[4] #12 Search"}]}}`), nil
	}
	return nil, errors.New("unexpected: " + strings.Join(args, " "))
}

func TestReadFindsTheReposSessionsOnEveryMachine(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	ours := checkout(t, filepath.Join(home, "r.12-search"), "O/R", "12-search")
	other := checkout(t, filepath.Join(home, "other"), "o/other", "main")
	log := filepath.Join(home, "pi.jsonl")
	os.WriteFile(log, []byte(piSay(1, "hi")+"\n"), 0o644)
	proj := filepath.Join(home, ".agent-work", "projects", "-x")
	os.MkdirAll(proj, 0o755)
	os.WriteFile(filepath.Join(proj, "abc-1.jsonl"), []byte(`{"type":"assistant","timestamp":"`+ts(2)+`","message":{"role":"assistant","content":[{"type":"text","text":"x"}]}}`+"\n"), 0o644)

	h := herd{agents: map[string]string{
		"": strings.Join([]string{agent("free", "p1", "working", "path", log, ours), agent("stranger", "p2", "idle", "path", log, other),
			agent("spec5-owner", "p3", "idle", "", "", home), agent("herr-nilsson-r", "p4", "idle", "", "", home)}, ","),
		"Remote": agent("", "p9", "idle", "id", "abc-1", ours),
	}}
	var targets []string
	shell := func(ctx context.Context, target, script, in string) ([]byte, error) {
		targets = append(targets, target)
		return Shell(ctx, "", script, in) // the far machine is this one
	}
	r := Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: shell}
	kids := []nilsson.Kid{{Name: "Spec5-Owner", Issue: 5}}
	round := r.Read(context.Background(), "o/r", kids, nil)
	got := map[string]Session{}
	for _, s := range round.Sessions {
		got[s.Key()] = s
	}
	if len(got) != 4 {
		t.Fatalf("sessions = %+v", round.Sessions)
	}
	if s := got["/free"]; s.Branch != "12-search" || len(s.Head) != 40 || s.Tab != "#12 Search" || !s.LogRead || !s.Log.Progress.Equal(at(1)) {
		t.Errorf("by checkout = %+v", s)
	}
	if s := got["/spec5-owner"]; s.Kid == nil || s.Kid.Issue != 5 || s.LogRead {
		t.Errorf("by the sessions file = %+v", s)
	}
	if s := got["Remote/p9"]; !s.LogRead || !s.Log.Progress.Equal(at(2)) {
		t.Errorf("a session named by its ID on another machine = %+v", s)
	}
	if strings.Join(targets, ",") != ",laptop" && strings.Join(targets, ",") != "laptop," {
		t.Errorf("shells on %q", targets)
	}
}

func TestReadSkipsALogThatDidNotChangeAndReadsOnlyATail(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	log := filepath.Join(home, "pi.jsonl")
	os.WriteFile(log, []byte(piSay(1, strings.Repeat("x", 2*tailBytes))+"\n"+piSay(3, "hi")+"\n"), 0o644)
	h := herd{agents: map[string]string{"": agent("a", "p1", "idle", "path", log, home)}}
	var out []byte
	r := Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: func(ctx context.Context, target, script, in string) (b []byte, err error) {
		b, err = Shell(ctx, "", script, in)
		if target == "" {
			out = b
		}
		return b, err
	}}
	kids := []nilsson.Kid{{Name: "a"}}
	round := r.Read(context.Background(), "o/r", kids, nil)
	if len(out) > tailBytes+4096 {
		t.Errorf("read %d bytes of the log", len(out))
	}
	s := round.Sessions[0]
	if !s.Log.Progress.Equal(at(3)) {
		t.Fatalf("log = %+v", s.Log)
	}
	round = r.Read(context.Background(), "o/r", kids, map[string]Log{s.Key(): s.Log})
	if len(out) > 1024 || !round.Sessions[0].LogRead || !round.Sessions[0].Log.Progress.Equal(at(3)) {
		t.Errorf("an unchanged log: read %d bytes, %+v", len(out), round.Sessions[0])
	}
	// A new session in the same pane starts over.
	prev := s.Log
	prev.Source, prev.Decide = "/gone.jsonl", "decide: x"
	if round = r.Read(context.Background(), "o/r", kids, map[string]Log{s.Key(): prev}); round.Sessions[0].Log.Decide != "" {
		t.Error("kept another session's decide")
	}
}

func TestReadReportsAMachineItCannotReach(t *testing.T) {
	h := herd{down: "Remote"}
	round := (&Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: Shell}).Read(context.Background(), "o/r", nil, nil)
	if round.Down[""] != "" || !strings.Contains(round.Down["Remote"], "unreachable") {
		t.Errorf("down = %q", round.Down)
	}
	// herdr answers, the shell does not: the session is known, its log is not.
	h = herd{agents: map[string]string{"Remote": agent("a", "p1", "working", "path", "/x.jsonl", "/x")}}
	r := Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: func(_ context.Context, target, _, _ string) ([]byte, error) { return nil, errors.New("ssh: no route") }}
	round = r.Read(context.Background(), "o/r", []nilsson.Kid{{Name: "a", Machine: "Remote"}}, nil)
	if len(round.Sessions) != 1 || round.Sessions[0].LogRead || !strings.Contains(round.NoLogs["Remote"], "no route") {
		t.Errorf("round = %+v", round)
	}
}
