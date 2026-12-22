package gh

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
)

// byQuery answers each gh call with the first canned output whose key the
// call contains.
type byQuery struct {
	calls []string
	out   [][2]string
}

func (f *byQuery) Run(_ context.Context, args ...string) ([]byte, error) {
	j := strings.Join(args, " ")
	f.calls = append(f.calls, j)
	for _, o := range f.out {
		if strings.Contains(j, o[0]) {
			return []byte(o[1]), nil
		}
	}
	return []byte(`{"data":{}}`), nil
}

const projectsJSON = `{"data":{"repository":{"projectsV2":{"nodes":[{"number":1,"closed":true},{"number":3,"closed":false},{"number":4,"closed":false}]}}}}`

func itemsPage(after, items string, next bool) string {
	cursor := `null`
	if next {
		cursor = `"c2"`
	}
	_ = after
	return `{"data":{"repository":{"projectV2":{"items":{"pageInfo":{"hasNextPage":` + map[bool]string{true: "true", false: "false"}[next] +
		`,"endCursor":` + cursor + `},"nodes":[` + items + `]}}}}}`
}

// The board is the repo's lowest open linked project (else --project's),
// read in pages: each issue item with its Priority, parent and sub-issues;
// other repos' issues and drafts left out, sub-issues off the project added.
func TestPriorityBoard(t *testing.T) {
	p1 := `{"content":{"number":10,"title":"Spec","state":"OPEN","repository":{"nameWithOwner":"o/r"},"parent":null,` +
		`"subIssuesSummary":{"total":3,"completed":1},"subIssues":{"nodes":[{"number":11,"title":"Sub a","state":"OPEN"},{"number":12,"title":"Sub b","state":"CLOSED"}]},` +
		`"labels":{"nodes":[{"name":"design"},{"name":"bug"}]},` +
		`"blockedBy":{"nodes":[{"number":5,"state":"OPEN","repository":{"nameWithOwner":"o/r"}},{"number":4,"state":"CLOSED","repository":{"nameWithOwner":"o/r"}},` +
		`{"number":6,"state":"OPEN","repository":{"nameWithOwner":"o/other"}}]},` +
		`"issueFieldValues":{"nodes":[{},{"name":"High","field":{"name":"Priority"}}]}}},` +
		`{"content":{}},` +
		`{"content":{"number":99,"title":"Elsewhere","state":"OPEN","repository":{"nameWithOwner":"o/other"}}}`
	p2 := `{"content":{"number":11,"title":"Sub a","state":"OPEN","repository":{"nameWithOwner":"o/r"},"parent":{"number":10},` +
		`"subIssuesSummary":{"total":0,"completed":0},"subIssues":{"nodes":[]},"issueFieldValues":{"nodes":[{"name":"x","field":{"name":"Size"}}]}}}`
	f := &byQuery{out: [][2]string{
		{"projectsV2(", projectsJSON},
		{"after=c2", itemsPage("c2", p2, false)},
		{"projectV2(number:$number)", itemsPage("", p1, true)},
	}}
	c := New(f, "o/r")
	got, err := c.PriorityBoard(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []forge.Issue{
		{Number: 10, Title: "Spec", Priority: "High", Open: true, Subs: []int{11, 12}, Done: 1, Total: 3, Labels: []string{"design", "bug"}, Blockers: []string{"#5", "o/other#6"}},
		{Number: 11, Title: "Sub a", Open: true, Parent: 10},
		{Number: 12, Title: "Sub b", Parent: 10, OffBoard: true},
	}
	if !strings.Contains(boardQuery, "blockedBy(first:50)") {
		t.Error("the query asks for no blockers")
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("board =\n%+v\nwant\n%+v", got, want)
	}
	if len(f.calls) != 3 || !strings.Contains(f.calls[1], "number=3") || !strings.Contains(f.calls[2], "number=3") {
		t.Errorf("calls = %q", f.calls)
	}
	// The project is looked up once; --project skips the lookup.
	if _, err := c.PriorityBoard(context.Background()); err != nil || len(f.calls) != 5 {
		t.Errorf("second read: %v, %d calls", err, len(f.calls))
	}
	f2 := &byQuery{out: f.out}
	c2 := New(f2, "o/r")
	c2.Project = 4
	if _, err := c2.PriorityBoard(context.Background()); err != nil || strings.Contains(strings.Join(f2.calls, "\n"), "projectsV2(") || !strings.Contains(f2.calls[0], "number=4") {
		t.Errorf("--project: %v %q", err, f2.calls)
	}
}

// A failed or missing project read is an error.
func TestPriorityBoardErrors(t *testing.T) {
	for _, c := range []struct{ name, projects, items, want string }{
		{"projects", `{"errors":[{"message":"no scope"}]}`, "", "no scope"},
		{"items", projectsJSON, `{"errors":[{"message":"rate"}]}`, "rate"},
		{"gone", projectsJSON, `{"data":{"repository":{"projectV2":null}}}`, "project 3 not found for o/r"},
	} {
		c := c
		f := &byQuery{out: [][2]string{{"projectsV2(", c.projects}, {"projectV2(number", c.items}}}
		if _, err := New(f, "o/r").PriorityBoard(context.Background()); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err = %v", c.name, err)
		}
	}
}

// A project with no issues reads as an empty board, not as not read yet.
func TestPriorityBoardEmpty(t *testing.T) {
	f := &byQuery{out: [][2]string{{"projectsV2(", projectsJSON}, {"projectV2(number", itemsPage("", "", false)}}}
	got, err := New(f, "o/r").PriorityBoard(context.Background())
	if err != nil || got == nil || len(got) != 0 {
		t.Errorf("board = %#v, %v", got, err)
	}
}

func TestPriorityBoardNoProject(t *testing.T) {
	c := New(&byQuery{out: [][2]string{{"projectsV2(", `{"data":{"repository":{"projectsV2":{"nodes":[{"number":1,"closed":true}]}}}}`}}}, "o/r")
	if _, err := c.PriorityBoard(context.Background()); err == nil || !strings.Contains(err.Error(), "no open project") {
		t.Errorf("err = %v", err)
	}
}

// An item's Priority is its issue field, else the board's own Priority field.
func TestPriorityBoardProjectField(t *testing.T) {
	item := func(number, project, issue string) string {
		return `{"fieldValueByName":` + project + `,"content":{"number":` + number + `,"title":"t","state":"OPEN",` +
			`"repository":{"nameWithOwner":"o/r"},"issueFieldValues":{"nodes":[` + issue + `]}}}`
	}
	items := item("1", `{"name":"Medium"}`, "") + "," +
		item("2", `{"name":"Low"}`, `{"name":"High","field":{"name":"Priority"}}`) + "," +
		item("3", `null`, "")
	f := &byQuery{out: [][2]string{{"projectsV2(", projectsJSON}, {"projectV2(number", itemsPage("", items, false)}}}
	got, err := New(f, "o/r").PriorityBoard(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []forge.Issue{
		{Number: 1, Title: "t", Priority: "Medium", Open: true},
		{Number: 2, Title: "t", Priority: "High", Open: true},
		{Number: 3, Title: "t", Open: true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("board =\n%+v\nwant\n%+v", got, want)
	}
	if !strings.Contains(f.calls[1], `fieldValueByName(name:"Priority")`) {
		t.Errorf("query does not ask for the project field: %s", f.calls[1])
	}
}

// Every issue says whether its repo has a Priority field, on issues or on the
// project; a sub-issue's own Priority is not asked for, which cost 54 points a page.
func TestPriorityBoardNamesThePriorityField(t *testing.T) {
	item := `{"content":{"number":1,"title":"Spec","state":"OPEN","repository":{"nameWithOwner":"o/r"},` +
		`"subIssues":{"nodes":[{"number":2,"title":"Sub","state":"OPEN"}]}}}`
	for name, c := range map[string]struct {
		issue, project string
		want           bool
	}{
		"neither": {`[{}]`, `[{"name":"Status"}]`, false},
		"issue":   {`[{"name":"Priority"}]`, `[]`, true},
		"project": {`[]`, `[{"name":"Priority"}]`, true},
	} {
		page := `{"data":{"repository":{"issueFields":{"nodes":` + c.issue + `},"projectV2":{"fields":{"nodes":` + c.project +
			`},"items":{"pageInfo":{"hasNextPage":false},"nodes":[` + item + `]}}}}}`
		f := &byQuery{out: [][2]string{{"projectsV2(", projectsJSON}, {"projectV2(number", page}}}
		got, err := New(f, "o/r").PriorityBoard(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 2 || got[0].PriorityField != c.want || got[1].PriorityField != c.want {
			t.Errorf("%s: %+v", name, got)
		}
		if n := strings.Count(f.calls[1], "issueFieldValues("); n != 1 {
			t.Errorf("issueFieldValues asked for %d times, want once, for the items only: %s", n, f.calls[1])
		}
		if strings.Contains(f.calls[1], "field(name:") {
			t.Errorf("a project is asked for its fields: %s", f.calls[1])
		}
	}
}
