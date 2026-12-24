package nilsson_test

import (
	"testing"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// A Gitea repo is named with its host; its agent is named by the repo alone.
func TestNilssonAgentOfAGiteaRepo(t *testing.T) {
	for _, repo := range []string{"o/Web", "git.test/o/Web", "git.test/sub/o/Web"} {
		if got := nilsson.NilssonAgent(repo); got != "herr-nilsson-web" {
			t.Errorf("%s: %s", repo, got)
		}
	}
}
