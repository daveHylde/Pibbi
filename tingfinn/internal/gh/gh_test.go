package gh

import (
	"context"
	"reflect"
	"strings"
	"testing"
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
		`{"number":42,"title":"Add","author":{"login":"erin"},"mergeStateStatus":"BEHIND","autoMergeRequest":{"enabledAt":"x"},` +
		`"commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"FAILURE"}}}]},"reviewThreads":{"nodes":[{"isResolved":false},{"isResolved":true}]},"closingIssuesReferences":{"nodes":[{"number":7}]}}]}}}}`}
	prs, err := New(f, "o/r").OpenPRs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []OpenPR{{Number: 42, Title: "Add", Author: "erin", MergeState: "BEHIND", AutoMerge: true, ChecksState: "fail", OpenThreads: 1, Closes: []int{7}}}
	if !reflect.DeepEqual(prs, want) {
		t.Errorf("OpenPRs = %+v, want %+v", prs, want)
	}
	if !strings.HasSuffix(f.calls[0], "-f name=r -f owner=o") {
		t.Errorf("graphql vars: %s", f.calls[0])
	}
}

func TestGraphQLErrors(t *testing.T) {
	f := &fake{out: `{"errors":[{"message":"nope"}]}`}
	if _, err := New(f, "o/r").OpenPRs(context.Background()); err == nil || !strings.Contains(err.Error(), "nope") {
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
	_ = c.Browse(ctx, 3)
	want := []string{
		"issue list --state open --label needs-triage --limit 100 --json number,title -R o/r",
		"pr merge 3 --disable-auto -R o/r",
		"browse 3 -R o/r",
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
