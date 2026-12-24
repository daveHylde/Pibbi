package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
	f := &fake{out: `{"data":{"repository":{"nameWithOwner":"o/r","pullRequests":{"nodes":[` +
		`{"number":42,"title":"Add","author":{"login":"erin"},"mergeStateStatus":"BEHIND","autoMergeRequest":{"enabledAt":"2026-12-19T20:00:00Z"},` +
		`"commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"FAILURE"}}}]},"reviewThreads":{"nodes":[{"isResolved":false},{"isResolved":true}]},"closingIssuesReferences":{"nodes":[{"number":7,"repository":{"nameWithOwner":"o/r"}}]}}]}}}}`}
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
	f := &fake{out: `{"data":{"repository":{"nameWithOwner":"o/r","pullRequests":{"nodes":[{"number":2,"createdAt":"2026-12-20T08:00:00Z","closingIssuesReferences":{"nodes":[{"number":5,"repository":{"nameWithOwner":"o/r"}}]},"timelineItems":{"nodes":[{"createdAt":"2026-12-20T11:00:00Z","label":{"name":"needs-human"}}]}},` +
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
	if prs[0].VerifyIssue != "#5" || prs[1].VerifyIssue != "#6" {
		t.Errorf("issues to verify = %q, %q, want the closed #5 and the spec branch's #6", prs[0].VerifyIssue, prs[1].VerifyIssue)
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

// seq answers each call with the next of its outputs; past the last it fails.
type seq struct {
	fake
	outs []string
}

func (s *seq) Run(ctx context.Context, args ...string) ([]byte, error) {
	_, _ = s.fake.Run(ctx, args...)
	if len(s.calls) > len(s.outs) {
		return nil, errors.New("boom")
	}
	return []byte(s.outs[len(s.calls)-1]), nil
}

// openPRs is o/r's answer to the PR query: these PRs, and its own #7 and #8
// labelled needs-human.
func openPRs(prs ...string) string {
	return `{"data":{"repository":{"nameWithOwner":"o/r","pullRequests":{"nodes":[` + strings.Join(prs, ",") +
		`]},"verify":{"nodes":[{"number":7},{"number":8}]}}}}`
}

// closing is a PR on branch that closes these issues, each "owner/name number".
func closing(branch string, issues ...string) string {
	nodes := make([]string, len(issues))
	for i, is := range issues {
		repo, n, _ := strings.Cut(is, " ")
		nodes[i] = fmt.Sprintf(`{"number":%s,"id":"I_%s_%s","repository":{"nameWithOwner":%q}}`, n, repo, n, repo)
	}
	return fmt.Sprintf(`{"headRefName":%q,"closingIssuesReferences":{"nodes":[%s]}}`, branch, strings.Join(nodes, ","))
}

// A closing issue is read in its own repo: only o/r's numbers are matched with
// o/r's needs-human issues, the others by their own labels.
func TestOpenPRsIssuesElsewhere(t *testing.T) {
	f := &seq{outs: []string{
		openPRs(
			closing("a", "o/x 7"),
			closing("b", "o/x 9"),
			closing("c", "o/x 9", "o/r 8"),
			closing("spec/7-thing", "o/x 7"),
			closing("spec/8-thing", "o/x 9"),
		),
		`{"data":{"nodes":[{"id":"I_o/x_7","labels":{"nodes":[{"name":"ui"}]}},{"id":"I_o/x_9","labels":{"nodes":[{"name":"Needs-Human"}]}}]}}`,
	}}
	prs, _, err := New(f, "o/r").OpenPRs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var verify []string
	var closes [][]int
	for _, p := range prs {
		verify, closes = append(verify, p.VerifyIssue), append(closes, p.Closes)
	}
	// spec/7-thing's #7 is the one it closes in o/x; no closed issue has spec/8-thing's number, so that is o/r's.
	if want := []string{"", "o/x#9", "#8", "", "#8"}; !reflect.DeepEqual(verify, want) {
		t.Errorf("issues to verify = %q, want %q", verify, want)
	}
	if want := [][]int{nil, nil, {8}, nil, nil}; !reflect.DeepEqual(closes, want) {
		t.Errorf("closes = %v, want only o/r's: %v", closes, want)
	}
	if len(f.calls) != 2 || !strings.HasSuffix(f.calls[1], " -f ids[]=I_o/x_7 -f ids[]=I_o/x_9") {
		t.Errorf("calls = %q, want one more for each issue elsewhere once", f.calls)
	}
}

func TestOpenPRsNoIssueElsewhereIsOneCall(t *testing.T) {
	f := &seq{outs: []string{openPRs(closing("a", "o/r 7"))}}
	if _, _, err := New(f, "o/r").OpenPRs(context.Background()); err != nil || len(f.calls) != 1 {
		t.Errorf("calls = %d, err %v", len(f.calls), err)
	}
}

// GitHub takes at most 100 ids a query.
func TestOpenPRsIssuesElsewhereInHundreds(t *testing.T) {
	var issues []string
	for n := range 101 {
		issues = append(issues, fmt.Sprintf("o/x %d", n+1))
	}
	none := `{"data":{"nodes":[]}}`
	f := &seq{outs: []string{openPRs(closing("a", issues...)), none, none}}
	if _, _, err := New(f, "o/r").OpenPRs(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(f.calls) != 3 || strings.Count(f.calls[1], "ids[]=") != 100 || strings.Count(f.calls[2], "ids[]=") != 1 {
		t.Errorf("calls = %d", len(f.calls))
	}
}

// A failed read of the labels elsewhere keeps the PR list: only its flags are
// missing.
func TestOpenPRsIssuesElsewhereError(t *testing.T) {
	f := &seq{outs: []string{openPRs(closing("a", "o/x 7"), closing("b", "o/r 8"))}}
	prs, _, err := New(f, "o/r").OpenPRs(context.Background())
	if err == nil || !strings.Contains(err.Error(), "labels of closing issues in other repos: boom") {
		t.Errorf("err = %v", err)
	}
	if len(prs) != 2 || prs[0].VerifyIssue != "" || prs[1].VerifyIssue != "#8" {
		t.Errorf("OpenPRs = %+v", prs)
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
		"issue list --state open --label needs-triage --limit 100 --json number,title,labels -R o/r",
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
