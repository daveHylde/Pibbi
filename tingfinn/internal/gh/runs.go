package gh

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"time"
)

// Run is a GitHub Actions workflow run.
type Run struct {
	ID         int64
	Workflow   string // the workflow's name
	Branch     string // head branch
	PR         int    // the PR it runs for; 0 = none known
	Status     string // queued, in_progress, waiting, requested, pending or completed
	Conclusion string // when completed: success, failure, cancelled, timed_out, …
	URL        string
	Created    time.Time // queued at
	Started    time.Time // this attempt started (run_started_at)
	Updated    time.Time // last change; a completed run's end
}

// queuePR is the PR a merge queue branch (gh-readonly-queue/<base>/pr-<n>-<sha>) tests.
var queuePR = regexp.MustCompile(`^gh-readonly-queue/.+/pr-(\d+)-`)

// WorkflowRuns lists the repo's 50 newest workflow runs, newest first, in one
// REST call.
func (c *Client) WorkflowRuns(ctx context.Context) ([]Run, error) {
	repo := c.Repo
	if repo == "" {
		repo = "{owner}/{repo}" // gh api fills these in from the current directory's repo
	}
	b, err := c.r.Run(ctx, "api", "repos/"+repo+"/actions/runs?per_page=50")
	if err != nil {
		return nil, err
	}
	var data struct {
		Runs []struct {
			ID           int64     `json:"id"`
			Name         string    `json:"name"`
			HeadBranch   string    `json:"head_branch"`
			Status       string    `json:"status"`
			Conclusion   string    `json:"conclusion"`
			HTMLURL      string    `json:"html_url"`
			CreatedAt    time.Time `json:"created_at"`
			RunStartedAt time.Time `json:"run_started_at"`
			UpdatedAt    time.Time `json:"updated_at"`
			PullRequests []struct {
				Number int `json:"number"`
			} `json:"pull_requests"`
		} `json:"workflow_runs"`
	}
	if err := json.Unmarshal(b, &data); err != nil {
		return nil, fmt.Errorf("gh api actions/runs: parse: %w", err)
	}
	out := []Run{}
	for _, r := range data.Runs {
		run := Run{ID: r.ID, Workflow: r.Name, Branch: r.HeadBranch, Status: r.Status, Conclusion: r.Conclusion, URL: r.HTMLURL,
			Created: r.CreatedAt, Started: r.RunStartedAt, Updated: r.UpdatedAt}
		if len(r.PullRequests) > 0 {
			run.PR = r.PullRequests[0].Number
		} else if g := queuePR.FindStringSubmatch(r.HeadBranch); g != nil {
			run.PR, _ = strconv.Atoi(g[1])
		}
		out = append(out, run)
	}
	return out, nil
}
