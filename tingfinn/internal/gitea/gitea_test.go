package gitea_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gitea"
)

const repo = "git.test/o/r"

// fake answers forge's commands by the start of their arguments and records them.
type fake struct {
	out   map[string]string
	fail  map[string]bool
	calls []string
}

func (f *fake) Run(_ context.Context, args ...string) ([]byte, error) {
	call := strings.Join(args, " ")
	f.calls = append(f.calls, call)
	best := ""
	for k := range f.out {
		if strings.HasPrefix(call, k) && len(k) > len(best) {
			best = k
		}
	}
	for k := range f.fail {
		if strings.HasPrefix(call, k) {
			return nil, errors.New("forge: connection refused")
		}
	}
	if best == "" {
		return nil, errors.New("unexpected: " + call)
	}
	return []byte(f.out[best]), nil
}

func (f *fake) asked(prefix string) int {
	n := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

const listed = `[{"number":7,"title":"two","body":"","author":{"login":"ann"},"headRefName":"b7","headRefOid":"s7","isDraft":true,
"createdAt":"2026-01-02T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z","labels":[],"mergeStateStatus":"DRAFT","statusCheckRollup":[]},
{"number":5,"title":"one","body":"- [x] #3 done\n- [ ] #4","author":{"login":"bob"},"headRefName":"spec/9-x","headRefOid":"s5","isDraft":false,
"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","labels":[{"name":"needs-human"}],"mergeStateStatus":"BEHIND",
"statusCheckRollup":[{"__typename":"CheckRun","status":"IN_PROGRESS","conclusion":""},{"__typename":"CheckRun","status":"COMPLETED","conclusion":"SUCCESS"},
{"__typename":"CheckRun","status":"COMPLETED","conclusion":"SKIPPED"},{"__typename":"StatusContext","state":"SUCCESS"}]}]`

const detail5 = `{"autoMergeRequest":{"enabledAt":"2026-01-03T00:00:00Z"},"reviewDecision":"APPROVED","changedFiles":2,
"files":[{"path":"a.go"}],"commits":[{"committedDate":"2026-01-04T00:00:00Z"}],
"closingIssuesReferences":[{"number":3,"url":"http://git.test/o/r/issues/3","repository":{"name":"r","owner":{"login":"o"}}},
{"number":1,"url":"http://git.test/o/other/issues/1","repository":{"name":"other","owner":{"login":"o"}}}]}`

const detail7 = `{"autoMergeRequest":null,"reviewDecision":"","changedFiles":0,"files":[],"commits":[],"closingIssuesReferences":[]}`

func forge() *fake {
	return &fake{fail: map[string]bool{}, out: map[string]string{
		"pr list --state open":                               listed,
		"pr list --state merged --limit 100 --json mergedAt": `[{"mergedAt":"2026-01-01T10:00:00Z"}]`,
		"pr view 5 --json autoMergeRequest":                  detail5,
		"pr view 7 --json autoMergeRequest":                  detail7,
		"api repos/{owner}/{repo}/issues/5/timeline":         `[{"event":"labeled","created_at":"2026-01-05T00:00:00Z","label":{"name":"needs-human"}},{"event":"labeled","created_at":"2026-01-06T00:00:00Z","label":{"name":"bug"}}]`,
		"api repos/{owner}/{repo}/issues/7/timeline":         `[{"event":"ready_for_review","created_at":"2026-01-07T00:00:00Z"}]`,
		"pr threads 5": `[{"isResolved":false},{"isResolved":true},{"isResolved":false}]`,
		"pr threads 7": `[]`,
		"issue list --state all --label needs-human":            `[{"number":9}]`,
		"issue view http://git.test/o/other/issues/1 --json la": `{"labels":[{"name":"needs-human"}]}`,
	}}
}

func day(d int) time.Time { return time.Date(2026, 1, d, 0, 0, 0, 0, time.UTC) }

func TestOpenPRs(t *testing.T) {
	f := forge()
	prs, merged, err := gitea.New(f, repo).OpenPRs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(prs) != 2 || prs[0].Number != 5 || prs[1].Number != 7 || len(merged) != 1 {
		t.Fatalf("oldest first, with the merged: %+v %v", prs, merged)
	}
	p := prs[0]
	if p.Title != "one" || p.Author != "bob" || p.HeadRefName != "spec/9-x" || p.IsDraft || p.MergeState != "BEHIND" || p.ReviewDecision != "APPROVED" {
		t.Errorf("basics: %+v", p)
	}
	if p.ChecksState != "pending" || p.ChecksDone != 2 || p.ChecksTotal != 3 || p.OpenThreads != 2 {
		t.Errorf("checks and threads: %+v", p)
	}
	if !p.AutoMerge || !p.QueuedAt.Equal(day(3)) || !p.Moved.Equal(day(5)) {
		t.Errorf("auto-merge and moved: %v %v %v", p.AutoMerge, p.QueuedAt, p.Moved)
	}
	if !slices.Equal(p.Closes, []int{3}) || !slices.Equal(p.Landed, []int{3}) || p.VerifyIssue != "#9" || !slices.Equal(p.Files, []string{"a.go"}) || !p.MoreFiles {
		t.Errorf("issues and files: %+v", p)
	}
	d := prs[1]
	if !d.IsDraft || d.ChecksState != "" || d.AutoMerge || !d.Moved.Equal(day(7)) || d.VerifyIssue != "" {
		t.Errorf("draft: %+v", d)
	}
	if f.asked("pr list --state open --limit 100") != 1 || !strings.HasSuffix(f.calls[0], " -R "+repo) {
		t.Errorf("calls: %q", f.calls)
	}
}

func TestOpenPRsChecksAndOtherRepoFlag(t *testing.T) {
	f := forge()
	f.out["issue list --state all --label needs-human"] = `[]`
	for state, rollup := range map[string]string{
		"fail": `[{"__typename":"CheckRun","status":"COMPLETED","conclusion":"CANCELLED"},{"__typename":"StatusContext","state":"PENDING"}]`,
		"pass": `[{"__typename":"StatusContext","state":"SUCCESS"}]`,
	} {
		f.out["pr list --state open"] = `[{"number":5,"updatedAt":"2026-01-01T00:00:00Z","statusCheckRollup":` + rollup + `}]`
		prs, _, err := gitea.New(f, repo).OpenPRs(context.Background())
		if err != nil || prs[0].ChecksState != state || prs[0].VerifyIssue != "o/other#1" {
			t.Errorf("%s: %+v %v", state, prs, err)
		}
	}
	f.fail["issue view"] = true
	prs, _, err := gitea.New(f, repo).OpenPRs(context.Background())
	if len(prs) != 1 || err == nil {
		t.Errorf("another repo's labels not read: the list comes with the error: %v %v", prs, err)
	}
}

func TestRefreshReadsOnlyWhatChanged(t *testing.T) {
	f := forge()
	c := gitea.New(f, repo)
	read := func() {
		t.Helper()
		if _, _, err := c.OpenPRs(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	read()
	read()
	// Resolving a thread does not change the PR: one that has threads is asked for them again.
	if f.asked("pr view 5") != 1 || f.asked("pr threads 5") != 2 || f.asked("pr threads 7") != 1 || f.asked("pr list --state merged") != 1 || f.asked("pr list --state open") != 2 {
		t.Errorf("unchanged PRs are not read again: %q", f.calls)
	}
	f.out["pr list --state open"] = strings.Replace(listed, `"updatedAt":"2026-01-01T00:00:00Z"`, `"updatedAt":"2026-01-08T00:00:00Z"`, 1)
	read()
	if f.asked("pr view 5") != 2 || f.asked("pr view 7") != 1 || f.asked("pr list --state merged") != 1 {
		t.Errorf("only the changed one: %q", f.calls)
	}
	// #7 left the list: the merged ones are read anew.
	f.out["pr list --state open"] = `[]`
	read()
	if f.asked("pr list --state merged --limit 100 --json mergedAt") != 2 {
		t.Errorf("merged: %q", f.calls)
	}
}

func TestThreadsAreReadAgain(t *testing.T) {
	f := forge()
	c := gitea.New(f, repo)
	if _, _, err := c.OpenPRs(context.Background()); err != nil {
		t.Fatal(err)
	}
	f.out["pr threads 5"] = `[{"isResolved":true}]`
	prs, _, err := c.OpenPRs(context.Background())
	if err != nil || prs[0].OpenThreads != 0 {
		t.Errorf("resolved: %+v %v", prs, err)
	}
	f.fail["pr threads 5"] = true
	if prs, _, err := c.OpenPRs(context.Background()); err == nil || prs != nil {
		t.Errorf("the threads cannot be read: %v %v", prs, err)
	}
}

func TestOpenPRsFails(t *testing.T) {
	for _, call := range []string{"pr list --state open", "pr view 5", "api repos/{owner}/{repo}/issues/5/timeline", "pr threads 5", "issue list", "pr list --state merged"} {
		f := forge()
		f.fail[call] = true
		prs, merged, err := gitea.New(f, repo).OpenPRs(context.Background())
		if err == nil || prs != nil || merged != nil {
			t.Errorf("%s: nothing with the error, so the board keeps its last list: %v %v %v", call, prs, merged, err)
		}
	}
	f := forge()
	f.out["pr list --state open"] = "nonsense"
	if _, _, err := gitea.New(f, repo).OpenPRs(context.Background()); err == nil {
		t.Error("an unreadable answer is an error")
	}
}

func TestLanded(t *testing.T) {
	f := &fake{fail: map[string]bool{}, out: map[string]string{
		"issue view 1": `{"state":"CLOSED","url":"http://git.test/o/r/issues/1"}`,
		"issue view 2": `{"state":"OPEN","url":"http://git.test/o/r/issues/2"}`,
		"issue view 3": `{"state":"OPEN","url":"http://git.test/o/r/issues/3"}`,
		"issue view 4": `{"state":"CLOSED","url":"http://git.test/o/r/pulls/4"}`,
		"issue view 5": `{"state":"CLOSED","url":"http://git.test/o/r/pulls/5"}`,
		"pr view 4":    `{"state":"MERGED"}`,
		"pr view 5":    `{"state":"CLOSED"}`,
		"pr list --state merged --limit 100 --json closingIssuesReferences": `[{"closingIssuesReferences":[{"number":3,"url":"http://git.test/o/r/issues/3"}]}]`,
	}}
	c := gitea.New(f, repo)
	for n, want := range map[int][2]bool{1: {true, true}, 2: {false, false}, 3: {true, true}, 4: {true, true}, 5: {false, true}} {
		landed, err := c.Landed(context.Background(), n)
		if err != nil {
			t.Fatal(err)
		}
		finished, err := c.Finished(context.Background(), n)
		if err != nil || landed != want[0] || finished != want[1] {
			t.Errorf("#%d: landed %v finished %v %v, want %v", n, landed, finished, err, want)
		}
	}
	if f.asked("pr list --state merged") != 1 {
		t.Errorf("the merged PRs are read once: %q", f.calls)
	}
	for _, call := range []string{"issue view", "pr view", "pr list"} {
		f.fail = map[string]bool{call: true}
		n := map[string]int{"issue view": 1, "pr view": 4, "pr list": 2}[call]
		if _, err := gitea.New(f, repo).Landed(context.Background(), n); err == nil {
			t.Errorf("%s fails: no error", call)
		}
	}
}

func TestTheRestGoesThroughForge(t *testing.T) {
	f := &fake{out: map[string]string{
		"api repos/{owner}/{repo}/actions/runs?per_page=50": `{"workflow_runs":[{"id":3,"name":"CI","status":"completed","pull_requests":[{"number":5}]}]}`,
		"pr merge 5 --disable-auto":                         "",
		"pr view 5 --json state":                            "OPEN\n",
		"issue list --state open --label needs-triage":      `[{"number":1,"title":"t","labels":[]}]`,
	}}
	c := gitea.New(f, repo)
	cx := context.Background()
	runs, err := c.WorkflowRuns(cx)
	if err != nil || len(runs) != 1 || runs[0].PR != 5 {
		t.Errorf("runs: %v %v", runs, err)
	}
	if err := c.PRDisableAutoMerge(cx, 5); err != nil {
		t.Error(err)
	}
	if st, err := c.PRState(cx, 5); st != "OPEN" || err != nil {
		t.Errorf("state: %q %v", st, err)
	}
	if tri, err := c.TriageIssues(cx); len(tri) != 1 || err != nil {
		t.Errorf("triage: %v %v", tri, err)
	}
	for _, call := range f.calls {
		if !strings.HasSuffix(call, " -R "+repo) {
			t.Errorf("not this repo: %q", call)
		}
	}
	if board, err := c.PriorityBoard(cx); board != nil || err == nil {
		t.Errorf("the Priority board is not read yet, and says so: %v %v", board, err)
	}
}

func TestResolve(t *testing.T) {
	cx := context.Background()
	f := &fake{out: map[string]string{"repo gitea": repo + "\n"}}
	for given, want := range map[string]string{"": repo, "git.test/o/x": "git.test/o/x", "o/x": ""} {
		if got, err := gitea.Resolve(cx, f, given); got != want || err != nil {
			t.Errorf("%q: %q %v", given, got, err)
		}
	}
	f.out["repo gitea"] = "\n"
	if got, err := gitea.Resolve(cx, f, ""); got != "" || err != nil {
		t.Errorf("a GitHub checkout: %q %v", got, err)
	}
}

func TestForgeRunner(t *testing.T) {
	out, err := gitea.ForgeRunner{Path: "echo"}.Run(context.Background(), "a", "b")
	if err != nil || string(out) != "a b\n" {
		t.Errorf("%q %v", out, err)
	}
	_, err = gitea.ForgeRunner{Path: "sh"}.Run(context.Background(), "-c", "echo why >&2; exit 1")
	if err == nil || !strings.Contains(err.Error(), "why") {
		t.Errorf("stderr: %v", err)
	}
	_, err = gitea.ForgeRunner{Path: "false"}.Run(context.Background())
	if err == nil {
		t.Error("no error")
	}
}
