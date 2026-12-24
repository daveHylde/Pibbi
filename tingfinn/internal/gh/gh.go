// Package gh reads and writes what the dashboard needs from GitHub through the
// gh CLI: open PRs, needs-triage issues, and auto-merge off.
package gh

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Runner executes gh with the given arguments and returns stdout.
type Runner interface {
	Run(ctx context.Context, args ...string) ([]byte, error)
}

// ExecRunner runs the real gh binary.
type ExecRunner struct{}

// Run implements Runner. On failure the error includes trimmed stderr.
func (ExecRunner) Run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "gh", args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			return nil, fmt.Errorf("gh %s: %w: %s", strings.Join(args, " "), err, msg)
		}
		return nil, fmt.Errorf("gh %s: %w", strings.Join(args, " "), err)
	}
	return stdout.Bytes(), nil
}

// Client runs gh against Repo ("owner/name"); empty Repo is the current directory's.
type Client struct {
	r    Runner
	Repo string
	// Project is the priority board's project number; 0 = the repo's
	// lowest-numbered open linked project, looked up once.
	Project int
}

// New returns a Client.
func New(r Runner, repo string) *Client { return &Client{r: r, Repo: repo} }

func (c *Client) run(ctx context.Context, args ...string) ([]byte, error) {
	if c.Repo != "" {
		args = append(args, "-R", c.Repo)
	}
	return c.r.Run(ctx, args...)
}

// ResolveRepo returns "owner/name" for the configured or current repo.
func (c *Client) ResolveRepo(ctx context.Context) (string, error) {
	// gh repo view takes the repo positionally and rejects -R.
	args := []string{"repo", "view"}
	if c.Repo != "" {
		args = append(args, c.Repo)
	}
	out, err := c.r.Run(ctx, append(args, "--json", "nameWithOwner", "-q", ".nameWithOwner")...)
	return strings.TrimSpace(string(out)), err
}

// OpenPR is an open pull request with what the dashboard needs to say where it
// stands: merge state, auto-merge, checks and unresolved threads.
type OpenPR struct {
	Number         int
	Title          string
	Author         string
	HeadRefName    string
	IsDraft        bool
	ReviewDecision string // APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or ""
	MergeState     string // mergeStateStatus: BEHIND, BLOCKED, CLEAN, DIRTY, UNSTABLE, …
	AutoMerge      bool   // auto-merge is on (queued)
	ChecksState    string // pass, fail, pending or ""
	OpenThreads    int    // unresolved review threads
	Labels         []string
	Closes         []int // the issues of the PR's own repo that it closes on merge (closing references)
	Landed         []int // the issues on its body's ticked task-list lines: a spec PR's landed tickets
	ChecksDone     int   // checks finished on its last commit, skipped ones left out
	ChecksTotal    int
	VerifyIssue    string    // an issue it closes, or its spec/<n>- branch names, labelled needs-human: #n, elsewhere owner/name#n; "" = none
	Files          []string  // the paths it changes, the first 100
	MoreFiles      bool      // it changes more than Files has
	QueuedAt       time.Time // auto-merge was turned on
	// Moved is when it last moved: opened, its last commit, marked draft or
	// ready for review, or labelled needs-human while it still is.
	Moved time.Time
}

const openPRsQuery = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){` +
	`pullRequests(first:100,states:[OPEN],orderBy:{field:CREATED_AT,direction:ASC}){nodes{` +
	`number title body isDraft createdAt author{login} headRefName reviewDecision mergeStateStatus autoMergeRequest{enabledAt} ` +
	`commits(last:1){nodes{commit{committedDate statusCheckRollup{state contexts{checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}} ` +
	`reviewThreads(first:100){nodes{isResolved}} labels(first:20){nodes{name}} closingIssuesReferences(first:10){nodes{number id repository{nameWithOwner}}} ` +
	`changedFiles files(first:100){nodes{path}} ` +
	`timelineItems(last:20,itemTypes:[READY_FOR_REVIEW_EVENT,CONVERT_TO_DRAFT_EVENT,LABELED_EVENT]){nodes{` +
	`... on ReadyForReviewEvent{createdAt} ... on ConvertToDraftEvent{createdAt} ... on LabeledEvent{createdAt label{name}}}}}} ` +
	`verify:issues(first:100,labels:["` + NeedsHuman + `"],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number}} ` +
	`merged:pullRequests(first:100,states:[MERGED],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{mergedAt}} nameWithOwner}}`

// issueLabelsQuery reads the labels of closing issues in other repos. Asked for
// under closingIssuesReferences they would raise the polled openPRsQuery from
// about 2 to 12 GitHub points.
const issueLabelsQuery = `query($ids:[ID!]!){nodes(ids:$ids){... on Issue{id labels(first:20){nodes{name}}}}}`

// closingIssue is an issue a PR closes on merge.
type closingIssue struct {
	Number     int    `json:"number"`
	ID         string `json:"id"`
	Repository struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
}

// tickedLine is a ticked task-list line whose text starts with an issue.
var tickedLine = regexp.MustCompile(`(?m)^[ \t]*[-*] \[[xX]\] #(\d+)\b`)

// TickedIssues is the issues on body's ticked task-list lines; nil for none.
func TickedIssues(body string) []int {
	var out []int
	for _, m := range tickedLine.FindAllStringSubmatch(body, -1) {
		if n, err := strconv.Atoi(m[1]); err == nil {
			out = append(out, n)
		}
	}
	return out
}

// NeedsHuman is the flag label for work agents implement and a human verifies
// before it merges.
const NeedsHuman = "needs-human"

// HasLabel reports whether p carries label name.
func (p OpenPR) HasLabel(name string) bool {
	for _, l := range p.Labels {
		if strings.EqualFold(l, name) {
			return true
		}
	}
	return false
}

// stateCount is how many checks are in one state.
type stateCount struct {
	State string `json:"state"`
	Count int    `json:"count"`
}

// checkCounts adds up the checks that finished and all of them, without the
// skipped ones: they never run.
func checkCounts(counts []stateCount) (done, total int) {
	for _, c := range counts {
		switch c.State {
		case "SKIPPED":
			continue
		case "QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED", "EXPECTED":
		default:
			done += c.Count
		}
		total += c.Count
	}
	return done, total
}

// OpenPRs lists up to 100 open pull requests, oldest first, and when the last
// merged ones (up to 100) merged. When only the read of the labels of closing
// issues in other repos fails, both lists come back with the error, and no PR
// is flagged from such an issue; any other error returns neither.
func (c *Client) OpenPRs(ctx context.Context) ([]OpenPR, []time.Time, error) {
	var data struct {
		Repository struct {
			NameWithOwner string `json:"nameWithOwner"`
			PullRequests  struct {
				Nodes []struct {
					Number    int       `json:"number"`
					Title     string    `json:"title"`
					Body      string    `json:"body"`
					IsDraft   bool      `json:"isDraft"`
					CreatedAt time.Time `json:"createdAt"`
					Author    struct {
						Login string `json:"login"`
					} `json:"author"`
					HeadRefName      string `json:"headRefName"`
					ReviewDecision   string `json:"reviewDecision"`
					MergeStateStatus string `json:"mergeStateStatus"`
					AutoMergeRequest *struct {
						EnabledAt time.Time `json:"enabledAt"`
					} `json:"autoMergeRequest"`
					Commits struct {
						Nodes []struct {
							Commit struct {
								CommittedDate     time.Time `json:"committedDate"`
								StatusCheckRollup *struct {
									State    string `json:"state"`
									Contexts struct {
										Runs     []stateCount `json:"checkRunCountsByState"`
										Statuses []stateCount `json:"statusContextCountsByState"`
									} `json:"contexts"`
								} `json:"statusCheckRollup"`
							} `json:"commit"`
						} `json:"nodes"`
					} `json:"commits"`
					ReviewThreads struct {
						Nodes []struct {
							IsResolved bool `json:"isResolved"`
						} `json:"nodes"`
					} `json:"reviewThreads"`
					Labels struct {
						Nodes []struct {
							Name string `json:"name"`
						} `json:"nodes"`
					} `json:"labels"`
					ClosingIssuesReferences struct {
						Nodes []closingIssue `json:"nodes"`
					} `json:"closingIssuesReferences"`
					ChangedFiles int `json:"changedFiles"`
					Files        struct {
						Nodes []struct {
							Path string `json:"path"`
						} `json:"nodes"`
					} `json:"files"`
					TimelineItems struct {
						Nodes []struct {
							CreatedAt time.Time `json:"createdAt"`
							Label     *struct {
								Name string `json:"name"`
							} `json:"label"`
						} `json:"nodes"`
					} `json:"timelineItems"`
				} `json:"nodes"`
			} `json:"pullRequests"`
			Verify struct {
				Nodes []struct {
					Number int `json:"number"`
				} `json:"nodes"`
			} `json:"verify"`
			Merged struct {
				Nodes []struct {
					MergedAt time.Time `json:"mergedAt"`
				} `json:"nodes"`
			} `json:"merged"`
		} `json:"repository"`
	}
	if err := c.graphQL(ctx, openPRsQuery, &data); err != nil {
		return nil, nil, err
	}
	repo := data.Repository.NameWithOwner
	var elsewhere []string // ids of the closing issues in other repos
	for _, n := range data.Repository.PullRequests.Nodes {
		for _, i := range n.ClosingIssuesReferences.Nodes {
			if i.Repository.NameWithOwner != repo && !slices.Contains(elsewhere, i.ID) {
				elsewhere = append(elsewhere, i.ID)
			}
		}
	}
	flagged, err := c.needsHuman(ctx, elsewhere)
	if err != nil {
		err = fmt.Errorf("labels of closing issues in other repos: %w", err)
	}
	var merged []time.Time
	for _, n := range data.Repository.Merged.Nodes {
		merged = append(merged, n.MergedAt)
	}
	out := []OpenPR{}
	for _, n := range data.Repository.PullRequests.Nodes {
		p := OpenPR{
			Number: n.Number, Title: n.Title, Author: n.Author.Login, HeadRefName: n.HeadRefName, IsDraft: n.IsDraft,
			ReviewDecision: n.ReviewDecision, MergeState: n.MergeStateStatus, AutoMerge: n.AutoMergeRequest != nil,
			Moved: n.CreatedAt, MoreFiles: n.ChangedFiles > len(n.Files.Nodes), Landed: TickedIssues(n.Body),
		}
		moved := func(t time.Time) {
			if t.After(p.Moved) {
				p.Moved = t
			}
		}
		if n.AutoMergeRequest != nil {
			p.QueuedAt = n.AutoMergeRequest.EnabledAt
		}
		if cs := n.Commits.Nodes; len(cs) > 0 {
			moved(cs[0].Commit.CommittedDate)
			if r := cs[0].Commit.StatusCheckRollup; r != nil {
				p.ChecksState = rollupState(r.State)
				p.ChecksDone, p.ChecksTotal = checkCounts(append(r.Contexts.Runs, r.Contexts.Statuses...))
			}
		}
		for _, f := range n.Files.Nodes {
			p.Files = append(p.Files, f.Path)
		}
		for _, t := range n.ReviewThreads.Nodes {
			if !t.IsResolved {
				p.OpenThreads++
			}
		}
		for _, l := range n.Labels.Nodes {
			p.Labels = append(p.Labels, l.Name)
		}
		closing := n.ClosingIssuesReferences.Nodes
		for _, i := range closing {
			if i.Repository.NameWithOwner == repo {
				p.Closes = append(p.Closes, i.Number)
			}
		}
		// The branch names an issue of this repo, unless a closing issue has its number.
		for _, i := range data.Repository.Verify.Nodes {
			if slices.Contains(p.Closes, i.Number) || strings.HasPrefix(p.HeadRefName, fmt.Sprintf("spec/%d-", i.Number)) &&
				!slices.ContainsFunc(closing, func(c closingIssue) bool { return c.Number == i.Number }) {
				p.VerifyIssue = fmt.Sprintf("#%d", i.Number)
				break
			}
		}
		if at := slices.IndexFunc(closing, func(i closingIssue) bool { return flagged[i.ID] }); p.VerifyIssue == "" && at >= 0 {
			p.VerifyIssue = fmt.Sprintf("%s#%d", closing[at].Repository.NameWithOwner, closing[at].Number)
		}
		for _, e := range n.TimelineItems.Nodes {
			if e.Label == nil || strings.EqualFold(e.Label.Name, NeedsHuman) && p.HasLabel(NeedsHuman) {
				moved(e.CreatedAt)
			}
		}
		out = append(out, p)
	}
	return out, merged, err
}

const landedQuery = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issueOrPullRequest(number:$n){` +
	`... on Issue{issueState:state closedByPullRequestsReferences(first:20,includeClosedPrs:true){nodes{state}}} ` +
	`... on PullRequest{prState:state}}}}`

// Landed reports whether issue n is closed or a PR that closes it is merged; n
// may be a PR, then whether it is merged.
func (c *Client) Landed(ctx context.Context, n int) (bool, error) {
	done, _, err := c.landedOrDropped(ctx, n)
	return done, err
}

// Finished is Landed, or n is a PR closed without merging.
func (c *Client) Finished(ctx context.Context, n int) (bool, error) {
	done, dropped, err := c.landedOrDropped(ctx, n)
	return done || dropped, err
}

// landedOrDropped is Landed, and whether n is a PR closed without merging.
func (c *Client) landedOrDropped(ctx context.Context, n int) (done, dropped bool, err error) {
	var data struct {
		Repository struct {
			Item *struct {
				IssueState string `json:"issueState"`
				PRState    string `json:"prState"`
				ClosedBy   struct {
					Nodes []struct {
						State string `json:"state"`
					} `json:"nodes"`
				} `json:"closedByPullRequestsReferences"`
			} `json:"issueOrPullRequest"`
		} `json:"repository"`
	}
	if err := c.graphQL(ctx, landedQuery, &data, "-F", "n="+strconv.Itoa(n)); err != nil {
		return false, false, err
	}
	i := data.Repository.Item
	if i == nil {
		return false, false, nil
	}
	done = i.IssueState == "CLOSED" || i.PRState == "MERGED"
	for _, p := range i.ClosedBy.Nodes {
		done = done || p.State == "MERGED"
	}
	return done, i.PRState == "CLOSED", nil
}

// needsHuman says which of the issues with these ids are labelled needs-human.
func (c *Client) needsHuman(ctx context.Context, ids []string) (map[string]bool, error) {
	flagged := map[string]bool{}
	for chunk := range slices.Chunk(ids, 100) {
		var vars []string
		for _, id := range chunk {
			vars = append(vars, "-f", "ids[]="+id)
		}
		var data struct {
			Nodes []struct {
				ID     string `json:"id"`
				Labels struct {
					Nodes []struct {
						Name string `json:"name"`
					} `json:"nodes"`
				} `json:"labels"`
			} `json:"nodes"`
		}
		if err := c.graphQL(ctx, issueLabelsQuery, &data, vars...); err != nil {
			return nil, err
		}
		for _, i := range data.Nodes {
			for _, l := range i.Labels.Nodes {
				if strings.EqualFold(l.Name, NeedsHuman) {
					flagged[i.ID] = true
				}
			}
		}
	}
	return flagged, nil
}

// graphQL runs query with the repo's owner and name as variables, plus vars
// (gh's -f/-F pairs), and decodes the response's "data" object into out.
func (c *Client) graphQL(ctx context.Context, query string, out any, vars ...string) error {
	owner, name, ok := strings.Cut(c.Repo, "/")
	repoVars := []string{"-F", "owner={owner}", "-F", "name={repo}"}
	if ok {
		repoVars = []string{"-f", "name=" + name, "-f", "owner=" + owner}
	}
	args := append([]string{"api", "graphql", "-f", "query=" + query}, repoVars...)
	b, err := c.r.Run(ctx, append(args, vars...)...)
	if err != nil {
		return err
	}
	var resp struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(b, &resp); err != nil {
		return fmt.Errorf("gh api graphql: parse: %w", err)
	}
	if len(resp.Errors) > 0 {
		msgs := make([]string, len(resp.Errors))
		for i, e := range resp.Errors {
			msgs[i] = e.Message
		}
		return errors.New("graphql: " + strings.Join(msgs, "; "))
	}
	if len(resp.Data) == 0 {
		return nil
	}
	if err := json.Unmarshal(resp.Data, out); err != nil {
		return fmt.Errorf("gh api graphql: parse data: %w", err)
	}
	return nil
}

func rollupState(s string) string {
	switch s {
	case "SUCCESS":
		return "pass"
	case "FAILURE", "ERROR":
		return "fail"
	case "PENDING", "EXPECTED":
		return "pending"
	}
	return ""
}

// TriageIssue is an open issue labelled needs-triage.
type TriageIssue struct {
	Number int     `json:"number"`
	Title  string  `json:"title"`
	Labels []Label `json:"labels"`
}

// Label is an issue's label.
type Label struct {
	Name string `json:"name"`
}

// TriageLimit is how many issues that need triage are asked for.
const TriageLimit = 100

// TriageIssues lists up to TriageLimit open issues labelled needs-triage.
func (c *Client) TriageIssues(ctx context.Context) ([]TriageIssue, error) {
	b, err := c.run(ctx, "issue", "list", "--state", "open", "--label", "needs-triage", "--limit", strconv.Itoa(TriageLimit), "--json", "number,title,labels")
	if err != nil {
		return nil, err
	}
	out := []TriageIssue{}
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, fmt.Errorf("gh issue list: parse: %w", err)
	}
	return out, nil
}

// PRDisableAutoMerge turns auto-merge off for PR n, which takes it off a merge train.
func (c *Client) PRDisableAutoMerge(ctx context.Context, n int) error {
	_, err := c.run(ctx, "pr", "merge", strconv.Itoa(n), "--disable-auto")
	return err
}

// PRState is PR n's state: OPEN, CLOSED or MERGED.
func (c *Client) PRState(ctx context.Context, n int) (string, error) {
	out, err := c.run(ctx, "pr", "view", strconv.Itoa(n), "--json", "state", "--jq", ".state")
	return strings.TrimSpace(string(out)), err
}
