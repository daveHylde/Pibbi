package gitea_test

import (
	"context"
	"reflect"
	"strings"
	"testing"

	board "github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gitea"
)

// #1 is a spec with an open ticket (#2) and a closed one (#3), and is blocked by
// an issue of this repo and one of another; #4 has no Priority.
const issues = `[
{"number":1,"title":"spec","url":"http://git.test/o/r/issues/1","labels":[{"name":"priority:low"},{"name":"Priority:High"},{"name":"parked"}],
"blockedBy":{"nodes":[{"number":4,"state":"OPEN","url":"http://git.test/o/r/issues/4"},{"number":9,"state":"OPEN","url":"http://git.test/o/x/issues/9"},
{"number":8,"state":"CLOSED","url":"http://git.test/o/r/issues/8"}]},
"subIssues":{"nodes":[{"number":2,"title":"open ticket","state":"OPEN"},{"number":3,"title":"closed ticket","state":"CLOSED"}]}},
{"number":2,"title":"open ticket","url":"http://git.test/o/r/issues/2","labels":[{"name":"needs-triage"}],"blockedBy":{"nodes":[]},"subIssues":{"nodes":[]}},
{"number":4,"title":"loose","url":"http://git.test/o/r/issues/4","labels":[],"blockedBy":{"nodes":[]},"subIssues":{"nodes":[]}}]`

func TestPriorityBoard(t *testing.T) {
	f := &fake{out: map[string]string{"issue list": issues, "label list": `[{"name":"parked"},{"name":"priority:high"}]`}}
	got, err := gitea.New(f, repo).PriorityBoard(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []board.Issue{
		{Number: 1, Title: "spec", Priority: "High", Open: true, Subs: []int{2, 3}, Done: 1, Total: 2, Labels: []string{"parked"}, Blockers: []string{"#4", "o/x#9"}, PriorityField: true},
		{Number: 2, Title: "open ticket", Open: true, Parent: 1, Labels: []string{"needs-triage"}, PriorityField: true},
		{Number: 4, Title: "loose", Open: true, PriorityField: true},
		{Number: 3, Title: "closed ticket", Parent: 1, PriorityField: true, OffBoard: true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("board:\n%+v\nwant\n%+v", got, want)
	}
}

func TestPriorityBoardWithoutPriorityLabels(t *testing.T) {
	f := &fake{out: map[string]string{"issue list": `[]`, "label list": `[{"name":"parked"}]`}}
	got, err := gitea.New(f, repo).PriorityBoard(context.Background())
	if got == nil || len(got) != 0 || err != nil {
		t.Errorf("an empty board is read: %v %v", got, err)
	}
}

func TestPriorityBoardErrors(t *testing.T) {
	for _, call := range []string{"issue list", "label list"} {
		f := &fake{out: map[string]string{"issue list": issues, "label list": `[]`}, fail: map[string]bool{call: true}}
		if got, err := gitea.New(f, repo).PriorityBoard(context.Background()); got != nil || err == nil || !strings.Contains(err.Error(), "connection refused") {
			t.Errorf("%s: %v %v", call, got, err)
		}
	}
}
