package gh

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

type fake struct {
	calls []string
	out   string
}

func (f *fake) Run(_ context.Context, args ...string) ([]byte, error) {
	f.calls = append(f.calls, strings.Join(args, " "))
	return []byte(f.out), nil
}

func TestOpenPRs(t *testing.T) {
	f := &fake{out: `{"data":{"repository":{"pullRequests":{"nodes":[` +
		`{"number":42,"title":"Add","author":{"login":"erin"},"mergeStateStatus":"BEHIND","autoMergeRequest":{"enabledAt":"2026-12-19T20:00:00Z"},` +
		`"commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"FAILURE"}}}]},"reviewThreads":{"nodes":[{"isResolved":false},{"isResolved":true}]},"closingIssuesReferences":{"nodes":[{"number":7}]}}]}}}}`}
	prs, _, err := New(f, "o/r").OpenPRs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []OpenPR{{Number: 42, Title: "Add", Author: "erin", MergeState: "BEHIND", AutoMerge: true, ChecksState: "fail", OpenThreads: 1, Closes: []int{7},
		QueuedAt: time.Date(2026, 12, 19, 20, 0, 0, 0, time.UTC)}}
	if !reflect.DeepEqual(prs, want) {
		t.Errorf("OpenPRs = %+v, want %+v", prs, want)
	}
	if !strings.HasSuffix(f.calls[0], "-f name=r -f owner=o") {
		t.Errorf("graphql vars: %s", f.calls[0])
	}
}

// What the pull requests column needs: checks finished of all, the paths, when
// the PR last moved, and when the last merges were.
func TestOpenPRsProgress(t *testing.T) {
	f := &fake{out: `{"data":{"repository":{"pullRequests":{"nodes":[{"number":2,"createdAt":"2026-12-20T08:00:00Z","closingIssuesReferences":{"nodes":[{"number":5}]},"timelineItems":{"nodes":[{"createdAt":"2026-12-20T11:00:00Z","label":{"name":"needs-human"}}]}},` +
		`{"number":1,"headRefName":"spec/6-search","createdAt":"2026-12-20T08:00:00Z",` +
		`"commits":{"nodes":[{"commit":{"committedDate":"2026-12-20T09:00:00Z","statusCheckRollup":{"state":"PENDING","contexts":{` +
		`"checkRunCountsByState":[{"state":"SUCCESS","count":3},{"state":"SKIPPED","count":5},{"state":"IN_PROGRESS","count":2}],"statusContextCountsByState":[{"state":"FAILURE","count":1}]}}}}]},` +
		`"labels":{"nodes":[{"name":"needs-human"}]},"changedFiles":2,"files":{"nodes":[{"path":"a/b.go"}]},` +
		`"timelineItems":{"nodes":[{"createdAt":"2026-12-20T10:00:00Z"},{"createdAt":"2026-12-20T11:00:00Z","label":{"name":"needs-human"}},{"createdAt":"2026-12-20T12:00:00Z","label":{"name":"infra"}}]}}]},` +
		`"verify":{"nodes":[{"number":4},{"number":5},{"number":6}]},"merged":{"nodes":[{"mergedAt":"2026-12-20T07:00:00Z"}]}}}}`}
	prs, merged, err := New(f, "o/r").OpenPRs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if prs[0].VerifyIssue != 5 || prs[1].VerifyIssue != 6 {
		t.Errorf("issues to verify = %d, %d, want the closed #5 and the spec branch's #6", prs[0].VerifyIssue, prs[1].VerifyIssue)
	}
	if prs[0].Moved.Hour() != 8 {
		t.Errorf("a needs-human label since removed moved it: %v", prs[0].Moved)
	}
	p := prs[1]
	if p.ChecksDone != 4 || p.ChecksTotal != 6 {
		t.Errorf("checks = %d/%d, want 4/6", p.ChecksDone, p.ChecksTotal)
	}
	if !p.MoreFiles || !reflect.DeepEqual(p.Files, []string{"a/b.go"}) {
		t.Errorf("files = %v, more %v", p.Files, p.MoreFiles)
	}
	if want := time.Date(2026, 12, 20, 11, 0, 0, 0, time.UTC); !p.Moved.Equal(want) {
		t.Errorf("moved = %v, want the needs-human label's %v", p.Moved, want)
	}
	if len(merged) != 1 || merged[0].Hour() != 7 {
		t.Errorf("merged = %v", merged)
	}
}

func TestGraphQLErrors(t *testing.T) {
	f := &fake{out: `{"errors":[{"message":"nope"}]}`}
	if _, _, err := New(f, "o/r").OpenPRs(context.Background()); err == nil || !strings.Contains(err.Error(), "nope") {
		t.Errorf("err = %v", err)
	}
}

func TestWrites(t *testing.T) {
	f := &fake{out: `[{"number":9,"title":"T"}]`}
	c := New(f, "o/r")
	ctx := context.Background()
	tri, err := c.TriageIssues(ctx)
	if err != nil || len(tri) != 1 || tri[0].Number != 9 {
		t.Errorf("TriageIssues = %v, %v", tri, err)
	}
	_ = c.PRDisableAutoMerge(ctx, 3)
	want := []string{
		"issue list --state open --label needs-triage --limit 100 --json number,title -R o/r",
		"pr merge 3 --disable-auto -R o/r",
	}
	if !reflect.DeepEqual(f.calls, want) {
		t.Errorf("calls = %q", f.calls)
	}
}

func TestPRState(t *testing.T) {
	f := &fake{out: "MERGED\n"}
	st, err := New(f, "o/r").PRState(context.Background(), 7)
	if err != nil || st != "MERGED" || f.calls[0] != "pr view 7 --json state --jq .state -R o/r" {
		t.Errorf("PRState = %q, %v; calls %q", st, err, f.calls)
	}
}

func TestWorkflowRuns(t *testing.T) {
	f := &fake{out: `{"total_count":2,"workflow_runs":[` +
		`{"id":11,"name":"CI","display_title":"Add","head_branch":"feat/x","event":"pull_request","status":"in_progress","conclusion":null,` +
		`"created_at":"2026-12-21T10:00:00Z","run_started_at":"2026-12-21T10:01:00Z","updated_at":"2026-12-21T10:05:00Z","pull_requests":[{"number":42}],"html_url":"https://h/11"},` +
		`{"id":12,"name":"Deploy","head_branch":"gh-readonly-queue/main/pr-77-abc","event":"merge_group","status":"completed","conclusion":"failure",` +
		`"created_at":"2026-12-21T09:00:00Z","run_started_at":"2026-12-21T09:00:30Z","updated_at":"2026-12-21T09:10:00Z","pull_requests":[]}]}`}
	runs, err := New(f, "o/r").WorkflowRuns(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	at := func(s string) time.Time { v, _ := time.Parse(time.RFC3339, s); return v }
	want := []Run{
		{ID: 11, Workflow: "CI", Branch: "feat/x", PR: 42, Status: "in_progress", URL: "https://h/11",
			Created: at("2026-12-21T10:00:00Z"), Started: at("2026-12-21T10:01:00Z"), Updated: at("2026-12-21T10:05:00Z")},
		{ID: 12, Workflow: "Deploy", Branch: "gh-readonly-queue/main/pr-77-abc", PR: 77, Status: "completed", Conclusion: "failure",
			Created: at("2026-12-21T09:00:00Z"), Started: at("2026-12-21T09:00:30Z"), Updated: at("2026-12-21T09:10:00Z")},
	}
	if !reflect.DeepEqual(runs, want) {
		t.Errorf("WorkflowRuns = %+v, want %+v", runs, want)
	}
	if len(f.calls) != 1 || f.calls[0] != "api repos/o/r/actions/runs?per_page=50" {
		t.Errorf("calls = %q, want one runs call", f.calls)
	}
	f.calls = nil
	if _, err := New(f, "").WorkflowRuns(context.Background()); err != nil || f.calls[0] != "api repos/{owner}/{repo}/actions/runs?per_page=50" {
		t.Errorf("current repo: %v, %q", err, f.calls)
	}
	f.out = "not json"
	if _, err := New(f, "o/r").WorkflowRuns(context.Background()); err == nil {
		t.Error("bad JSON parsed")
	}
}

type failing struct{}

func (failing) Run(context.Context, ...string) ([]byte, error) {
	return nil, errors.New("rate limited")
}

func TestWorkflowRunsError(t *testing.T) {
	if _, err := New(failing{}, "o/r").WorkflowRuns(context.Background()); err == nil || !strings.Contains(err.Error(), "rate limited") {
		t.Errorf("err = %v", err)
	}
}

// Landed is the issues a PR body's ticked task-list lines start with.
func TestOpenPRsLanded(t *testing.T) {
	body := "Closes #496\r\n\r\n- [x] #471 landed\r\n- [ ] #472 not yet\r\n  * [X] #473: indented\r\n" +
		"- [x] after #474\r\n- [x] #475\r\n#476 [x]\r\n- [x] #99999999999999999999\r\n"
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	f := &fake{out: `{"data":{"repository":{"pullRequests":{"nodes":[{"number":1,"body":` + string(b) + `},{"number":2}]}}}}`}
	prs, _, err := New(f, "o/r").OpenPRs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if want := []int{471, 473, 475}; !reflect.DeepEqual(prs[0].Landed, want) {
		t.Errorf("landed = %v, want %v", prs[0].Landed, want)
	}
	if prs[1].Landed != nil {
		t.Errorf("no body, landed = %v", prs[1].Landed)
	}
	if !strings.Contains(f.calls[0], " body ") {
		t.Errorf("the query does not read the body: %s", f.calls[0])
	}
}
