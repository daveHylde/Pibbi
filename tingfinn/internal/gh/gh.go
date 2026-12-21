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
	"strconv"
	"strings"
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
	Closes         []int // the issues it closes on merge (closing references)
}

const openPRsQuery = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){` +
	`pullRequests(first:100,states:[OPEN],orderBy:{field:CREATED_AT,direction:ASC}){nodes{` +
	`number title isDraft author{login} headRefName reviewDecision mergeStateStatus autoMergeRequest{enabledAt} ` +
	`commits(last:1){nodes{commit{statusCheckRollup{state}}}} reviewThreads(first:100){nodes{isResolved}} labels(first:20){nodes{name}} closingIssuesReferences(first:10){nodes{number}}}}}}`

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

// OpenPRs lists up to 100 open pull requests, oldest first.
func (c *Client) OpenPRs(ctx context.Context) ([]OpenPR, error) {
	var data struct {
		Repository struct {
			PullRequests struct {
				Nodes []struct {
					Number  int    `json:"number"`
					Title   string `json:"title"`
					IsDraft bool   `json:"isDraft"`
					Author  struct {
						Login string `json:"login"`
					} `json:"author"`
					HeadRefName      string `json:"headRefName"`
					ReviewDecision   string `json:"reviewDecision"`
					MergeStateStatus string `json:"mergeStateStatus"`
					AutoMergeRequest *struct {
						EnabledAt string `json:"enabledAt"`
					} `json:"autoMergeRequest"`
					Commits struct {
						Nodes []struct {
							Commit struct {
								StatusCheckRollup *struct {
									State string `json:"state"`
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
						Nodes []struct {
							Number int `json:"number"`
						} `json:"nodes"`
					} `json:"closingIssuesReferences"`
				} `json:"nodes"`
			} `json:"pullRequests"`
		} `json:"repository"`
	}
	if err := c.graphQL(ctx, openPRsQuery, &data); err != nil {
		return nil, err
	}
	out := []OpenPR{}
	for _, n := range data.Repository.PullRequests.Nodes {
		p := OpenPR{
			Number: n.Number, Title: n.Title, Author: n.Author.Login, HeadRefName: n.HeadRefName, IsDraft: n.IsDraft,
			ReviewDecision: n.ReviewDecision, MergeState: n.MergeStateStatus, AutoMerge: n.AutoMergeRequest != nil,
		}
		if cs := n.Commits.Nodes; len(cs) > 0 && cs[0].Commit.StatusCheckRollup != nil {
			p.ChecksState = rollupState(cs[0].Commit.StatusCheckRollup.State)
		}
		for _, t := range n.ReviewThreads.Nodes {
			if !t.IsResolved {
				p.OpenThreads++
			}
		}
		for _, l := range n.Labels.Nodes {
			p.Labels = append(p.Labels, l.Name)
		}
		for _, i := range n.ClosingIssuesReferences.Nodes {
			p.Closes = append(p.Closes, i.Number)
		}
		out = append(out, p)
	}
	return out, nil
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
	Number int    `json:"number"`
	Title  string `json:"title"`
}

// TriageIssues lists up to 100 open issues labelled needs-triage.
func (c *Client) TriageIssues(ctx context.Context) ([]TriageIssue, error) {
	b, err := c.run(ctx, "issue", "list", "--state", "open", "--label", "needs-triage", "--limit", "100", "--json", "number,title")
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

// Browse opens PR or issue n in the browser.
func (c *Client) Browse(ctx context.Context, n int) error {
	_, err := c.run(ctx, "browse", strconv.Itoa(n))
	return err
}
