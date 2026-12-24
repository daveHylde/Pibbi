package dash

import (
	"testing"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
)

// A Gitea repo's name carries its host; the screen names the forge it reads.
func TestPullLineNamesTheForge(t *testing.T) {
	m, _ := pullsModel(t)
	m.repo = "git.example.com/o/r"
	p := gh.OpenPR{Number: 11, AutoMerge: true, MergeState: "CLEAN"}
	if l := m.pullLine(p, 2); l.waits != "Gitea to merge it" {
		t.Errorf("clean: %q", l.waits)
	}
}
