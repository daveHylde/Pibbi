package dash

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gitea"
)

// The same work twice: #5 is a spec with a closed and an open ticket, #8 is
// blocked, #9 waits for triage and #10 is parked without a Priority.
const sameOnGitHub = `{"data":{"repository":{"projectV2":{"items":{"pageInfo":{"hasNextPage":false},"nodes":[
{"content":{"number":5,"title":"Overview tab","state":"OPEN","repository":{"nameWithOwner":"o/r"},"subIssuesSummary":{"total":2,"completed":1},
"subIssues":{"nodes":[{"number":6,"title":"Cards","state":"CLOSED"},{"number":7,"title":"Keys","state":"OPEN"}]},"issueFieldValues":{"nodes":[{"name":"High","field":{"name":"Priority"}}]}}},
{"content":{"number":8,"title":"Docs pass","state":"OPEN","repository":{"nameWithOwner":"o/r"},"blockedBy":{"nodes":[{"number":10,"state":"OPEN","repository":{"nameWithOwner":"o/r"}}]},
"issueFieldValues":{"nodes":[{"name":"Medium","field":{"name":"Priority"}}]}}},
{"content":{"number":9,"title":"Untriaged thing","state":"OPEN","repository":{"nameWithOwner":"o/r"},"labels":{"nodes":[{"name":"needs-triage"}]}}},
{"content":{"number":10,"title":"Someday","state":"OPEN","repository":{"nameWithOwner":"o/r"},"labels":{"nodes":[{"name":"parked"}]}}}]}}}}}`

const sameOnGitea = `[
{"number":10,"title":"Someday","url":"http://git.test/o/r/issues/10","labels":[{"name":"parked"}],"blockedBy":{"nodes":[]},"subIssues":{"nodes":[]}},
{"number":9,"title":"Untriaged thing","url":"http://git.test/o/r/issues/9","labels":[{"name":"needs-triage"}],"blockedBy":{"nodes":[]},"subIssues":{"nodes":[]}},
{"number":8,"title":"Docs pass","url":"http://git.test/o/r/issues/8","labels":[{"name":"priority:medium"}],"blockedBy":{"nodes":[{"number":10,"state":"OPEN","url":"http://git.test/o/r/issues/10"}]},"subIssues":{"nodes":[]}},
{"number":7,"title":"Keys","url":"http://git.test/o/r/issues/7","labels":[],"blockedBy":{"nodes":[]},"subIssues":{"nodes":[]}},
{"number":5,"title":"Overview tab","url":"http://git.test/o/r/issues/5","labels":[{"name":"priority:high"}],"blockedBy":{"nodes":[]},
"subIssues":{"nodes":[{"number":6,"title":"Cards","state":"CLOSED"},{"number":7,"title":"Keys","state":"OPEN"}]}}]`

// boardOf is the GitHub client with the Priority board of another.
type boardOf struct {
	*gh.Client
	board forge.Board
}

func (b boardOf) PriorityBoard(ctx context.Context) ([]forge.Issue, error) {
	return b.board.PriorityBoard(ctx)
}

func TestTheSameWorkOnGitHubAndGiteaGivesTheSameSnapshot(t *testing.T) {
	m, f, _ := overviewTest(t)
	now := time.Now()
	f.canned["api graphql -f query=query($owner:String!,$name:String!,$number:Int!"] = sameOnGitHub
	onGitea := &fakeRunner{empty: true, canned: map[string]string{"issue list": sameOnGitea, "label list": `[{"name":"priority:high"}]`}}
	snapshot := func(board forge.Board) string {
		s := New(boardOf{gh.New(f, "o/r"), board}, "o/r", m.ov.decisions, m.ov.sessions)
		s.herdr = m.herdr
		s.now = func() time.Time { return now }
		return s.Snapshot()
	}
	github := snapshot(gh.New(f, "o/r"))
	for _, want := range []string{"Overview tab", "1/2", "Docs pass", "#10", "Untriaged thing", "Someday"} {
		if !strings.Contains(github, want) {
			t.Fatalf("GitHub's snapshot lacks %q:\n%s", want, github)
		}
	}
	if got := snapshot(gitea.New(onGitea, "git.test/o/r")); got != github {
		t.Errorf("Gitea:\n%s\n\nGitHub:\n%s", got, github)
	}
}
