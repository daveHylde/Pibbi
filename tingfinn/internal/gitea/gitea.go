// Package gitea reads and writes what the dashboard needs from a Gitea repo,
// all of it through Pibbi's forge command. Where forge answers as gh does, the
// GitHub client's own code reads it; where GitHub answers in one GraphQL query,
// this package asks forge for the parts.
package gitea

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
)

// ForgeRunner runs forge, at Path, in the current directory.
type ForgeRunner struct{ Path string }

// Run implements gh.Runner. On failure the error includes trimmed stderr.
func (r ForgeRunner) Run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, r.Path, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			return nil, fmt.Errorf("forge %s: %w: %s", strings.Join(args, " "), err, msg)
		}
		return nil, fmt.Errorf("forge %s: %w", strings.Join(args, " "), err)
	}
	return stdout.Bytes(), nil
}

// Resolve is the Gitea repo that given names, or, with none given, the one of
// the current directory's remote, as `host/owner/name`; "" for a GitHub repo.
func Resolve(ctx context.Context, r gh.Runner, given string) (string, error) {
	if given != "" {
		if strings.Count(given, "/") < 2 {
			return "", nil
		}
		return given, nil
	}
	out, err := r.Run(ctx, "repo", "gitea")
	return strings.TrimSpace(string(out)), err
}

// inRepo names the repo in every call.
type inRepo struct {
	r    gh.Runner
	repo string
}

func (i inRepo) Run(ctx context.Context, args ...string) ([]byte, error) {
	return i.r.Run(ctx, append(args, "-R", i.repo)...)
}

// Client runs forge against one Gitea repo. It keeps what it read of each PR
// until the PR changes.
type Client struct {
	*gh.Client            // the triage issues, the runs, auto-merge off and a PR's state
	r          gh.Runner  // forge, without -R
	in         gh.Runner  // forge in the repo
	mu         sync.Mutex // guards what follows
	prs        map[int]detail
	merged     []time.Time
	mergedRead bool
	closed     map[string]bool // the URLs of the issues that merged PRs close; nil until read
}

// New returns a Client for repo (`host/owner/name`).
func New(r gh.Runner, repo string) *Client {
	in := inRepo{r, repo}
	return &Client{Client: gh.New(in, ""), r: r, in: in}
}

// read runs forge in the repo and decodes its JSON into out.
func (c *Client) read(ctx context.Context, out any, args ...string) error {
	return decode(ctx, c.in, out, args...)
}

func decode(ctx context.Context, r gh.Runner, out any, args ...string) error {
	b, err := r.Run(ctx, args...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, out); err != nil {
		return fmt.Errorf("forge %s: parse: %w", strings.Join(args, " "), err)
	}
	return nil
}

type label struct {
	Name string `json:"name"`
}

// listedPR is what the list of open PRs says of one: what may change without the
// PR changing (checks, behind or conflicts) and what tells whether it changed.
type listedPR struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	Body   string `json:"body"`
	Author struct {
		Login string `json:"login"`
	} `json:"author"`
	HeadRefName       string    `json:"headRefName"`
	HeadRefOid        string    `json:"headRefOid"`
	IsDraft           bool      `json:"isDraft"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
	Labels            []label   `json:"labels"`
	MergeStateStatus  string    `json:"mergeStateStatus"`
	StatusCheckRollup []check   `json:"statusCheckRollup"`
}

type check struct {
	Type       string `json:"__typename"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	State      string `json:"state"`
}

type closingIssue struct {
	Number     int    `json:"number"`
	URL        string `json:"url"`
	Repository struct {
		Name  string `json:"name"`
		Owner struct {
			Login string `json:"login"`
		} `json:"owner"`
	} `json:"repository"`
}

func (i closingIssue) repo() string { return i.Repository.Owner.Login + "/" + i.Repository.Name }

// detail is what only changes with the PR, read once until it does.
type detail struct {
	at        string // the PR's updatedAt and head when it was read
	threads   int    // the unresolved ones
	threaded  bool   // it has review threads, resolved or not
	AutoMerge *struct {
		EnabledAt time.Time `json:"enabledAt"`
	} `json:"autoMergeRequest"`
	ReviewDecision string `json:"reviewDecision"`
	ChangedFiles   int    `json:"changedFiles"`
	Files          []struct {
		Path string `json:"path"`
	} `json:"files"`
	Commits []struct {
		CommittedDate time.Time `json:"committedDate"`
	} `json:"commits"`
	timeline []struct {
		CreatedAt time.Time `json:"created_at"`
		Label     *label    `json:"label"`
	}
	Closing []closingIssue `json:"closingIssuesReferences"`
}

const detailFields = "autoMergeRequest,reviewDecision,changedFiles,files,commits,closingIssuesReferences"

// threads reads d's review threads. Resolving one does not change the PR, so
// those of a PR that has any are read at every refresh.
func (c *Client) threads(ctx context.Context, n string, d *detail) error {
	var all []struct {
		IsResolved bool `json:"isResolved"`
	}
	if err := c.read(ctx, &all, "pr", "threads", n, "--all"); err != nil {
		return err
	}
	d.threads, d.threaded = 0, len(all) > 0
	for _, t := range all {
		if !t.IsResolved {
			d.threads++
		}
	}
	return nil
}

// detail returns what was kept of p, read anew when p changed since.
func (c *Client) detail(ctx context.Context, p listedPR) (detail, error) {
	at := p.UpdatedAt.Format(time.RFC3339Nano) + " " + p.HeadRefOid
	n := strconv.Itoa(p.Number)
	if d, ok := c.prs[p.Number]; ok && d.at == at {
		if d.threaded {
			return d, c.threads(ctx, n, &d)
		}
		return d, nil
	}
	d := detail{at: at}
	if err := c.read(ctx, &d, "pr", "view", n, "--json", detailFields); err != nil {
		return d, err
	}
	// When labels were added and when it became a draft or ready: gh's pr view
	// does not say.
	if err := c.read(ctx, &d.timeline, "api", "repos/{owner}/{repo}/issues/"+n+"/timeline", "--paginate"); err != nil {
		return d, err
	}
	return d, c.threads(ctx, n, &d)
}

// OpenPRs lists up to 100 open pull requests, oldest first, and when the last
// merged ones merged, as gh.Client.OpenPRs does: when only the labels of closing
// issues in other repos cannot be read, both lists come with the error; any
// other error returns neither. The merged ones are read again only after a PR
// has left the open list.
func (c *Client) OpenPRs(ctx context.Context) ([]gh.OpenPR, []time.Time, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var list []listedPR
	if err := c.read(ctx, &list, "pr", "list", "--state", "open", "--limit", "100", "--json",
		"number,title,body,author,headRefName,headRefOid,isDraft,createdAt,updatedAt,labels,mergeStateStatus,statusCheckRollup"); err != nil {
		return nil, nil, err
	}
	slices.SortFunc(list, func(a, b listedPR) int { return a.CreatedAt.Compare(b.CreatedAt) })
	var verify []struct {
		Number int `json:"number"`
	}
	if len(list) > 0 {
		if err := c.read(ctx, &verify, "issue", "list", "--state", "all", "--label", gh.NeedsHuman, "--limit", "100", "--json", "number"); err != nil {
			return nil, nil, err
		}
	}
	prs, open := []gh.OpenPR{}, map[int]detail{}
	var partial error
	flagged := map[string]bool{} // closing issues in other repos, by URL
	for _, n := range list {
		d, err := c.detail(ctx, n)
		if err != nil {
			return nil, nil, err
		}
		open[n.Number] = d
		p := c.openPR(n, d)
		for _, i := range verify {
			if slices.Contains(p.Closes, i.Number) || strings.HasPrefix(p.HeadRefName, fmt.Sprintf("spec/%d-", i.Number)) &&
				!slices.ContainsFunc(d.Closing, func(x closingIssue) bool { return x.Number == i.Number }) {
				p.VerifyIssue = fmt.Sprintf("#%d", i.Number)
				break
			}
		}
		for _, i := range d.Closing {
			if p.VerifyIssue != "" || c.same(i) {
				continue
			}
			is, ok := flagged[i.URL]
			if !ok {
				var found struct {
					Labels []label `json:"labels"`
				}
				// Its URL names the repo.
				if err := decode(ctx, c.r, &found, "issue", "view", i.URL, "--json", "labels"); err != nil {
					partial = fmt.Errorf("labels of closing issues in other repos: %w", err)
					continue
				}
				is = slices.ContainsFunc(found.Labels, func(l label) bool { return strings.EqualFold(l.Name, gh.NeedsHuman) })
				flagged[i.URL] = is
			}
			if is {
				p.VerifyIssue = fmt.Sprintf("%s#%d", i.repo(), i.Number)
			}
		}
		prs = append(prs, p)
	}
	left := false
	for n := range c.prs {
		_, still := open[n]
		left = left || !still
	}
	if left || !c.mergedRead {
		var merged []struct {
			MergedAt time.Time `json:"mergedAt"`
		}
		if err := c.read(ctx, &merged, "pr", "list", "--state", "merged", "--limit", "100", "--json", "mergedAt"); err != nil {
			return nil, nil, err
		}
		c.merged = nil
		for _, m := range merged {
			c.merged = append(c.merged, m.MergedAt)
		}
		c.mergedRead, c.closed = true, nil
	}
	c.prs = open
	return prs, c.merged, partial
}

// same says whether i is an issue of this client's repo.
func (c *Client) same(i closingIssue) bool {
	return strings.HasSuffix(strings.ToLower("/"+c.in.(inRepo).repo), strings.ToLower("/"+i.repo()))
}

func (c *Client) openPR(n listedPR, d detail) gh.OpenPR {
	p := gh.OpenPR{Number: n.Number, Title: n.Title, Author: n.Author.Login, HeadRefName: n.HeadRefName, IsDraft: n.IsDraft,
		ReviewDecision: d.ReviewDecision, MergeState: n.MergeStateStatus, AutoMerge: d.AutoMerge != nil, OpenThreads: d.threads,
		Moved: n.CreatedAt, MoreFiles: d.ChangedFiles > min(len(d.Files), 100), Landed: gh.TickedIssues(n.Body)}
	moved := func(t time.Time) {
		if t.After(p.Moved) {
			p.Moved = t
		}
	}
	if d.AutoMerge != nil {
		p.QueuedAt = d.AutoMerge.EnabledAt
	}
	p.ChecksState, p.ChecksDone, p.ChecksTotal = checks(n.StatusCheckRollup)
	for _, f := range d.Files[:min(len(d.Files), 100)] {
		p.Files = append(p.Files, f.Path)
	}
	for _, l := range n.Labels {
		p.Labels = append(p.Labels, l.Name)
	}
	if len(d.Commits) > 0 {
		moved(d.Commits[len(d.Commits)-1].CommittedDate)
	}
	for _, e := range d.timeline {
		if e.Label == nil || strings.EqualFold(e.Label.Name, gh.NeedsHuman) && p.HasLabel(gh.NeedsHuman) {
			moved(e.CreatedAt)
		}
	}
	for _, i := range d.Closing {
		if c.same(i) {
			p.Closes = append(p.Closes, i.Number)
		}
	}
	return p
}

// checks is the state of a PR's checks and how many of them finished, skipped
// ones left out, as GitHub counts them.
func checks(rollup []check) (state string, done, total int) {
	failed, pending := false, false
	for _, c := range rollup {
		word := c.State
		if c.Type == "CheckRun" {
			word = c.Conclusion
			if c.Status != "COMPLETED" {
				word = "PENDING"
			}
		}
		switch word {
		case "SKIPPED":
			continue
		case "PENDING":
			pending = true
		case "FAILURE", "ERROR", "CANCELLED":
			failed = true
			done++
		default:
			done++
		}
		total++
	}
	switch {
	case failed:
		state = "fail"
	case pending:
		state = "pending"
	case len(rollup) > 0:
		state = "pass"
	}
	return state, done, total
}

// Landed reports whether issue n is closed or a merged PR closes it; n may be a
// PR, then whether it is merged.
func (c *Client) Landed(ctx context.Context, n int) (bool, error) {
	done, _, err := c.landedOrDropped(ctx, n)
	return done, err
}

// Finished is Landed, or n is a PR closed without merging.
func (c *Client) Finished(ctx context.Context, n int) (bool, error) {
	done, dropped, err := c.landedOrDropped(ctx, n)
	return done || dropped, err
}

func (c *Client) landedOrDropped(ctx context.Context, n int) (done, dropped bool, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var item struct {
		State string `json:"state"`
		URL   string `json:"url"`
	}
	if err := c.read(ctx, &item, "issue", "view", strconv.Itoa(n), "--json", "state,url"); err != nil {
		return false, false, err
	}
	if strings.Contains(item.URL, "/pulls/") {
		if err := c.read(ctx, &item, "pr", "view", strconv.Itoa(n), "--json", "state"); err != nil {
			return false, false, err
		}
		return item.State == "MERGED", item.State == "CLOSED", nil
	}
	if item.State == "CLOSED" {
		return true, false, nil
	}
	// Gitea may leave an issue open whose PR merged (one it depends on is open).
	if c.closed == nil {
		var merged []struct {
			Closing []closingIssue `json:"closingIssuesReferences"`
		}
		if err := c.read(ctx, &merged, "pr", "list", "--state", "merged", "--limit", "100", "--json", "closingIssuesReferences"); err != nil {
			return false, false, err
		}
		c.closed = map[string]bool{}
		for _, m := range merged {
			for _, i := range m.Closing {
				c.closed[i.URL] = true
			}
		}
	}
	return c.closed[item.URL], false, nil
}

// PriorityBoard says that it is not read: not yet on Gitea, and an empty board
// would read as no work.
func (c *Client) PriorityBoard(context.Context) ([]forge.Issue, error) {
	return nil, errors.New("not read from Gitea yet")
}
