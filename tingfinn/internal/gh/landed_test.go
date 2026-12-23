package gh

import (
	"context"
	"errors"
	"testing"
)

type oneAnswer struct {
	out string
	err error
}

func (a oneAnswer) Run(context.Context, ...string) ([]byte, error) { return []byte(a.out), a.err }

func TestLandedReadsAnIssueOrAPullRequest(t *testing.T) {
	item := func(s string) string { return `{"data":{"repository":{"issueOrPullRequest":` + s + `}}}` }
	for answer, want := range map[string]bool{
		item(`{"issueState":"CLOSED"}`): true,
		item(`{"issueState":"OPEN","closedByPullRequestsReferences":{"nodes":[{"state":"MERGED"}]}}`): true,
		item(`{"issueState":"OPEN","closedByPullRequestsReferences":{"nodes":[{"state":"CLOSED"}]}}`): false,
		item(`{"prState":"MERGED"}`): true,
		item(`{"prState":"CLOSED"}`): false,
		item(`null`):                 false,
	} {
		if got, err := New(oneAnswer{out: answer}, "o/r").Landed(context.Background(), 7); err != nil || got != want {
			t.Errorf("%s: %v, %v, want %v", answer, got, err, want)
		}
	}
	if _, err := New(oneAnswer{err: errors.New("offline")}, "o/r").Landed(context.Background(), 7); err == nil {
		t.Error("a failed call was no error")
	}
}

// Finished also counts a PR closed without merging.
func TestFinishedTakesAClosedPullRequestToo(t *testing.T) {
	item := func(s string) string { return `{"data":{"repository":{"issueOrPullRequest":` + s + `}}}` }
	for answer, want := range map[string]bool{
		item(`{"prState":"CLOSED"}`):    true,
		item(`{"prState":"MERGED"}`):    true,
		item(`{"prState":"OPEN"}`):      false,
		item(`{"issueState":"OPEN"}`):   false,
		item(`{"issueState":"CLOSED"}`): true,
		item(`null`):                    false,
	} {
		if got, err := New(oneAnswer{out: answer}, "o/r").Finished(context.Background(), 7); err != nil || got != want {
			t.Errorf("%s: %v, %v, want %v", answer, got, err, want)
		}
	}
}
