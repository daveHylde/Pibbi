package main

import (
	"context"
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
