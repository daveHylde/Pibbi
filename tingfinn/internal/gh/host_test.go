package gh_test

import (
	"testing"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
)

func TestTheHostTellsTheForge(t *testing.T) {
	for repo, want := range map[string]struct {
		short     string
		elsewhere bool
	}{
		"o/r":                             {"o/r", false},
		"github.com/o/r":                  {"o/r", false},
		"https://www.GitHub.com/o/r.git/": {"o/r", false},
		"ssh://git@github.com:22/o/r":     {"o/r", false},
		"git.test/o/r":                    {"git.test/o/r", true},
		"github.com.test/o/r":             {"github.com.test/o/r", true},
		"git.test:3000/github.com/o/r":    {"git.test:3000/github.com/o/r", true},
	} {
		if got := gh.Short(repo); got != want.short {
			t.Errorf("Short(%q) = %q", repo, got)
		}
		if got := gh.Elsewhere(repo); got != want.elsewhere {
			t.Errorf("Elsewhere(%q) = %v", repo, got)
		}
	}
}
