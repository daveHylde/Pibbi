package main

import (
	"context"
	"os"
	"path/filepath"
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
