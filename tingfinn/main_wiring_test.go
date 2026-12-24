package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gitea"
)

// A repo named with its host is a Gitea one.
func TestClientFollowsTheReposName(t *testing.T) {
	if c, ok := client("o/r").(*gh.Client); !ok {
		t.Errorf("o/r: %T", c)
	}
	if c, ok := client("git.example.com/o/r").(*gitea.Client); !ok {
		t.Errorf("with a host: %T", c)
	}
}

func TestResolveRepo(t *testing.T) {
	cx := context.Background()
	if name, err := resolveRepo(cx, "git.example.com/o/r"); err != nil || name != "git.example.com/o/r" {
		t.Errorf("given with a host: %q %v", name, err)
	}
	// Neither forge nor gh can run.
	t.Setenv("PATH", "")
	if name, err := resolveRepo(cx, ""); err == nil || name != "" {
		t.Errorf("nothing to ask: %q %v", name, err)
	}
}

// The host decides, not the slashes: GitHub's name with its host is GitHub's, as
// `--repo` and `close --repo` get it.
func TestGitHubsNameWithItsHost(t *testing.T) {
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\necho o/r\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	for _, given := range []string{"github.com/o/r", "https://github.com/o/r"} {
		if name, err := resolveRepo(context.Background(), given); err != nil || name != "o/r" {
			t.Errorf("--repo %s: %q %v", given, name, err)
		}
		if c, ok := client(given).(*gh.Client); !ok || c.Repo != "o/r" {
			t.Errorf("close --repo %s: %#v", given, client(given))
		}
	}
}

// A snapshot of a repo given by name runs to its end with nothing to ask.
func TestMainPrintsTheNamedReposSnapshot(t *testing.T) {
	args := os.Args
	t.Cleanup(func() { os.Args = args })
	os.Args = []string{"tingfinn", "snapshot", "--repo", "git.example.com/o/r", "--slots", ""}
	for _, name := range []string{"HOME", "XDG_STATE_HOME", "TMPDIR"} {
		t.Setenv(name, t.TempDir())
	}
	t.Setenv("PATH", "")
	out := stdout(t, main)
	if !strings.Contains(out, "git.example.com/o/r") {
		t.Errorf("no board of the repo:\n%s", out)
	}
}

func TestBoardRepoSaysWhyAndExits(t *testing.T) {
	code := 0
	exit = func(c int) { code = c }
	t.Cleanup(func() { exit = os.Exit })
	// Neither forge nor gh can run.
	t.Setenv("PATH", "")
	boardRepo("")
	if code != 1 {
		t.Errorf("exit code %d", code)
	}
	// gh answers, with no name.
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	code = 0
	if name := boardRepo(""); name != "" || code != 1 {
		t.Errorf("an empty name: %q, exit code %d", name, code)
	}
}

// stdout is what run writes to standard output.
func stdout(t *testing.T, run func()) string {
	f, err := os.CreateTemp(t.TempDir(), "out")
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stdout
	os.Stdout = f
	defer func() { os.Stdout = old }()
	run()
	b, err := os.ReadFile(f.Name())
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
