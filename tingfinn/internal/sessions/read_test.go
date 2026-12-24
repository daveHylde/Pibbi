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
	"time"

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
	if s := got["/free"]; s.Branch != "12-search" || len(s.Head) != 40 || s.Tab != "#12 Search" || s.TabID != "tp1" || !s.LogRead || !s.Log.Progress.Equal(at(1)) {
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

func TestReadFindsTheOldestUnreadMail(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_STATE_HOME", filepath.Join(home, "state"))
	box := func(name, pane string, files ...string) {
		dir := filepath.Join(home, "state", "herr-nilsson", "mail", name)
		if err := os.MkdirAll(filepath.Join(dir, "new"), 0o755); err != nil {
			t.Fatal(err)
		}
		for _, f := range append([]string{"../pane"}, files...) {
			if err := os.WriteFile(filepath.Join(dir, "new", f), []byte(pane+"\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	box("a", "p1", "1798000000000000000-1", "1798000060000000000-1")
	box("ci-p1", "p1", "1797999000-1") // the pane's second box, in whole seconds
	box("kids-box", "elsewhere", "1798000120000000000-1")
	box("c", "p3")
	box("d", "p4", "note")
	var agents []string
	var kids []nilsson.Kid
	for i, n := range []string{"a", "b", "c", "d"} {
		agents = append(agents, agent(n, fmt.Sprint("p", i+1), "idle", "", "", home))
		kids = append(kids, nilsson.Kid{Name: n})
	}
	kids[1].Inbox = "kids-box"
	h := herd{agents: map[string]string{"": strings.Join(agents, ",")}}
	round := (&Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: func(ctx context.Context, _, script, in string) ([]byte, error) {
		return Shell(ctx, "", script, in)
	}}).Read(context.Background(), "o/r", kids, nil)
	want := map[string]int64{"a": 1797999000, "b": 1798000120}
	for _, s := range round.Sessions {
		if s.Unread.IsZero() != (want[s.Name] == 0) || !s.Unread.IsZero() && s.Unread.Unix() != want[s.Name] {
			t.Errorf("%s: unread since %v, want %d", s.Name, s.Unread, want[s.Name])
		}
	}
	if len(round.Sessions) != 4 {
		t.Errorf("sessions = %+v", round.Sessions)
	}
}

func TestReadReportsAnswersItCannotUse(t *testing.T) {
	kids := []nilsson.Kid{{Name: "a"}}
	one := `{"result":{"agents":[` + agent("a", "p1", "idle", "", "", "/x") + `]}}`
	run := func(machines, agents, tabs string) func(context.Context, ...string) ([]byte, error) {
		return func(_ context.Context, args ...string) ([]byte, error) {
			out := map[string]string{"machine": machines, "agent": agents, "tab": tabs}[args[0]]
			if out == "" {
				return nil, errors.New("herdr failed")
			}
			return []byte(out), nil
		}
	}
	says := func(out string) func(context.Context, string, string, string) ([]byte, error) {
		return func(context.Context, string, string, string) ([]byte, error) { return []byte(out), nil }
	}
	for name, c := range map[string]struct {
		run          func(context.Context, ...string) ([]byte, error)
		out          string
		down, noLogs string // for "machines" or ""
	}{
		"no machine list": {run: run("", `{}`, `{}`), down: "herdr failed"},
		"no JSON":         {run: run("[]", "oops", `{}`), down: "parse"},
		"no tabs":         {run: run("[]", one, ""), down: "herdr failed"},
		"cut short":       {run: run("[]", one, `{}`), out: "", noLogs: "cut short"},
		"garbled":         {run: run("[]", one, `{}`), out: "x" + strings.Repeat(us, 5) + "y\n\x00", noLogs: "read the session logs"},
	} {
		round := (&Reader{Herdr: nilsson.Herdr{Run: c.run}, Shell: says(c.out)}).Read(context.Background(), "o/r", kids, nil)
		if down := round.Down[""] + round.Down["machines"]; !strings.Contains(down, c.down) || (c.down == "") != (down == "") {
			t.Errorf("%s: down = %q", name, round.Down)
		}
		if got := round.NoLogs[""]; !strings.Contains(got, c.noLogs) || (c.noLogs == "") != (got == "") {
			t.Errorf("%s: no logs = %q", name, got)
		}
	}
	if _, err := Shell(context.Background(), "", "echo broken >&2; exit 3", ""); err == nil || !strings.Contains(err.Error(), "broken") {
		t.Errorf("a failing script = %v", err)
	}
}

func TestOriginRepo(t *testing.T) {
	for url, want := range map[string]string{"git@github.com:o/r.git": "o/r", "https://github.com/o/r/": "o/r", "": "", "x": ""} {
		if got := originRepo(url); got != want {
			t.Errorf("originRepo(%q) = %q, want %q", url, got, want)
		}
	}
}

// A subagent that writes its own log is running, however long ago it was started.
func TestASubagentThatStillWritesIsOwnWorkAfterAnHour(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	now := time.Now()
	stamp := func(ago time.Duration) string { return now.Add(-ago).UTC().Format(time.RFC3339Nano) }
	parent := filepath.Join(home, "sessions", "--r--", "parent.jsonl")
	child := filepath.Join(home, "sessions", "--r.wt--", "child.jsonl") // it may work in a worktree
	other := filepath.Join(home, "sessions", "--r--", "other.jsonl")
	idShape := filepath.Join(home, "projects", "-r", "abc.jsonl")
	idChild := filepath.Join(home, "projects", "-r", "abc", "subagents", "agent-1.jsonl")
	launch := `{"type":"message","timestamp":"` + stamp(3*time.Hour) + `","message":{"role":"toolResult","toolCallId":"a","toolName":"Agent","content":[{"type":"text","text":"Agent started in background."}],"details":{"status":"background","agentId":"3e8d-1"}}}`
	write := func(path, line string, ago time.Duration) {
		t.Helper()
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(line+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(path, now.Add(-ago), now.Add(-ago))
	}
	header := func(of string) string { return `{"type":"session","id":"x","parentSession":"` + of + `"}` }
	write(parent, launch, 3*time.Hour)
	write(idShape, launch, 3*time.Hour)
	write(other, header("/somebody/else.jsonl"), time.Minute)
	write(child, header(parent), 2*time.Hour)
	write(idChild, "{}", 2*time.Hour)
	h := herd{agents: map[string]string{"": agent("a", "p1", "working", "path", parent, home) + "," + agent("b", "p2", "working", "path", idShape, home)}}
	r := Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: func(ctx context.Context, _, script, in string) ([]byte, error) { return Shell(ctx, "", script, in) }}
	kids := []nilsson.Kid{{Name: "a"}, {Name: "b"}}
	prev := map[string]Log{}
	look := func(want bool, what string) {
		t.Helper()
		round := r.Read(context.Background(), "o/r", kids, prev)
		for _, s := range round.Sessions {
			if s.Machine != "" {
				continue
			}
			prev[s.Key()] = s.Log
			if got := s.Log.OwnWork(now); got != want {
				t.Errorf("%s: %s own work = %t", what, s.Name, got)
			}
		}
	}
	look(false, "quiet for two hours")
	write(child, header(parent), 2*time.Minute)
	write(idChild, "{}", 2*time.Minute)
	look(true, "written two minutes ago")
}

// twoOfOneRoot reads two pi sessions under one sessions root, each with a
// subagent that wrote its log at its own time.
func twoOfOneRoot(t *testing.T) (root string, round Round, wrote map[string]time.Time) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	root = filepath.Join(home, "sessions")
	wrote = map[string]time.Time{}
	var agents []string
	for i, name := range []string{"a", "b"} {
		parent := filepath.Join(root, "--r--", name+".jsonl")
		child := filepath.Join(root, "--r.wt--", name+"-child.jsonl")
		os.MkdirAll(filepath.Dir(parent), 0o755)
		os.MkdirAll(filepath.Dir(child), 0o755)
		os.WriteFile(parent, []byte(piSay(1, "hi")+"\n"), 0o644)
		os.WriteFile(child, []byte(`{"type":"session","id":"x","parentSession":"`+parent+`"}`+"\n"), 0o644)
		wrote[name] = time.Now().Add(-time.Duration(i*10+5) * time.Minute).Truncate(time.Second).UTC()
		os.Chtimes(child, wrote[name], wrote[name])
		agents = append(agents, agent(name, "p"+name, "working", "path", parent, home))
	}
	h := herd{agents: map[string]string{"": strings.Join(agents, ",")}}
	r := Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: func(ctx context.Context, _, script, in string) ([]byte, error) { return Shell(ctx, "", script, in) }}
	return root, r.Read(context.Background(), "o/r", []nilsson.Kid{{Name: "a"}, {Name: "b"}}, nil), wrote
}

func TestEachSessionOfARootGetsItsOwnSubagentsTime(t *testing.T) {
	_, round, wrote := twoOfOneRoot(t)
	for _, s := range round.Sessions {
		if !s.Log.ChildAt.Equal(wrote[s.Name]) {
			t.Errorf("%s: child at %v, want %v", s.Name, s.Log.ChildAt, wrote[s.Name])
		}
	}
	if len(round.Sessions) != 2 {
		t.Errorf("sessions = %+v", round.Sessions)
	}
}

func TestASessionsRootIsScannedOnceForAllItsSessions(t *testing.T) {
	find, err := exec.LookPath("find")
	if err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	calls := filepath.Join(bin, "calls")
	os.WriteFile(filepath.Join(bin, "find"), []byte("#!/bin/sh\necho \"$1\" >>\""+calls+"\"\nexec \""+find+"\" \"$@\"\n"), 0o755)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	root, _, _ := twoOfOneRoot(t)
	b, _ := os.ReadFile(calls)
	n := 0
	for _, dir := range strings.Split(string(b), "\n") {
		if dir == root {
			n++
		}
	}
	if n != 1 {
		t.Errorf("the root was scanned %d times: %q", n, b)
	}
}

// A spec's session stands on its integration branch while its commits land on
// ticket branches that other worktrees hold: those are its movement too.
func TestHeadIsTheNewestCommitOfTheBranchAndItsTicketBranches(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	dir := filepath.Join(home, "r")
	git := func(dir string, sec int, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=x", "-c", "user.email=x@example.com"}, args...)...)
		cmd.Env = append(os.Environ(), fmt.Sprintf("GIT_COMMITTER_DATE=@%d +0000", 1798000000+sec))
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	commit := func(dir string, sec int) string {
		t.Helper()
		git(dir, sec, "commit", "-q", "--allow-empty", "-m", fmt.Sprint(sec))
		return git(dir, sec, "rev-parse", "HEAD")
	}
	os.MkdirAll(dir, 0o755)
	git(dir, 0, "init", "-q", "-b", "main")
	git(dir, 0, "remote", "add", "origin", "git@github.com:o/r.git")
	base := commit(dir, 0)
	git(dir, 0, "update-ref", "refs/remotes/origin/main", base)
	git(dir, 0, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")

	head := func(branch string) string {
		t.Helper()
		h := herd{agents: map[string]string{"": agent("a", "p1", "idle", "", "", dir)}}
		r := Reader{Herdr: nilsson.Herdr{Run: h.run}, Shell: func(ctx context.Context, _, script, in string) ([]byte, error) { return Shell(ctx, "", script, in) }}
		round := r.Read(context.Background(), "o/r", []nilsson.Kid{{Name: "a", Branch: branch}}, nil)
		if len(round.Sessions) != 1 || len(round.NoLogs) != 0 {
			t.Fatalf("round = %+v", round)
		}
		return round.Sessions[0].Head
	}
	is := func(branch, want, what string) {
		t.Helper()
		if got := head(branch); got != want {
			t.Errorf("%s: head = %q, want %q", what, got, want)
		}
	}

	git(dir, 0, "switch", "-q", "-c", "spec/1")
	first := commit(dir, 10)
	is("", first, "the branch alone")

	git(dir, 0, "branch", "other", "main")
	git(dir, 0, "worktree", "add", "-q", filepath.Join(home, "r.other"), "other")
	commit(filepath.Join(home, "r.other"), 500)
	is("", first, "an unrelated newer branch")

	git(dir, 0, "branch", "2-done")
	is("", first, "a merged ticket branch created")
	git(dir, 0, "branch", "-q", "-d", "2-done")
	is("", first, "a merged ticket branch deleted")

	ticket := filepath.Join(home, "r.3-ticket")
	git(dir, 0, "worktree", "add", "-q", "-b", "3-ticket", ticket)
	work := commit(ticket, 20)
	is("", work, "a commit on a ticket branch")
	is("spec/1", work, "the board names the branch")

	own := commit(dir, 30)
	is("", own, "a newer commit on the branch itself")
	work = commit(ticket, 40)
	is("", work, "the ticket branch moves again")
	git(dir, 50, "merge", "-q", "--no-ff", "-m", "merge", "3-ticket")
	merged := git(dir, 0, "rev-parse", "HEAD")
	git(dir, 0, "worktree", "remove", ticket)
	git(dir, 0, "branch", "-q", "-d", "3-ticket")
	is("", merged, "the merged ticket branch removed")

	// The fallbacks: the branch's own tip.
	is("spec/gone", "", "a missing branch")
	git(dir, 0, "branch", "spec/fresh", "main")
	git(dir, 0, "branch", "fresh-child", "other")
	is("spec/fresh", base, "no own commit")
	git(dir, 0, "switch", "-q", "main")
	unpushed := commit(dir, 60)
	git(dir, 0, "switch", "-q", "-c", "off-main")
	commit(dir, 600)
	is("main", unpushed, "the default branch")
	git(dir, 0, "switch", "-q", "spec/1")
	git(dir, 0, "branch", "4-ticket")
	git(dir, 0, "switch", "-q", "4-ticket")
	commit(dir, 70)
	git(dir, 0, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/nowhere")
	is("spec/1", merged, "a git error")
	git(dir, 0, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD")
	is("spec/1", merged, "no origin/HEAD")

	// Only a spec branch looks past its own tip, and at no other spec.
	git(dir, 0, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	git(dir, 0, "switch", "-q", "-c", "5-ticket", "spec/1")
	mine := commit(dir, 80)
	git(dir, 0, "switch", "-q", "spec/1")
	tip := commit(dir, 90)
	git(dir, 0, "switch", "-q", "4-ticket")
	sibling := commit(dir, 95)
	is("5-ticket", mine, "a ticket branch beside its spec and a sibling")
	git(dir, 0, "switch", "-q", "-c", "spec/2", "spec/1")
	commit(dir, 100)
	is("spec/1", sibling, "another spec stacked on this one")

	// for-each-ref alone failing, or saying nothing, leaves the branch's own tip.
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	for what, status := range map[string]int{"for-each-ref failing": 1, "for-each-ref printing nothing": 0} {
		wrapper := fmt.Sprintf("#!/bin/sh\nfor a in \"$@\"; do [ \"$a\" = for-each-ref ] && exit %d; done\nexec '%s' \"$@\"\n", status, real)
		if err := os.WriteFile(filepath.Join(bin, "git"), []byte(wrapper), 0o755); err != nil {
			t.Fatal(err)
		}
		is("spec/1", tip, what)
	}
}
