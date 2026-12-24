package dash

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// `close` closes the tab of an issue's or PR's row, for herr-nilsson when the
// user names one. Closing a tab ends live work, so whatever cannot be read or
// told refuses.

// stateStale is how old a published session state may be: a session writes it
// every 10 s (extensions/session-state.ts).
const stateStale = time.Minute

// published is what close reads of the state a session publishes (#463).
type published struct {
	PID     int      `json:"pid"`
	Started string   `json:"started"`
	Pane    string   `json:"pane"`
	Safe    bool     `json:"safe"`
	Reasons []string `json:"reasons"`

	running, fresh bool // its process still runs; the file was written lately
}

func (c Commands) close(cx context.Context, args []string) (string, error) {
	var decisions, repo string
	var issue, pr int
	set := flag.NewFlagSet("close", flag.ContinueOnError)
	set.SetOutput(io.Discard)
	strFlag(set, &decisions, "decisions")
	strFlag(set, &repo, "repo")
	intFlag(set, &issue, "issue")
	intFlag(set, &pr, "pr")
	err := set.Parse(args)
	switch {
	case err != nil:
		return "", fmt.Errorf("close: %w", err)
	case set.NArg() > 0:
		return "", fmt.Errorf("close: unexpected %q", set.Arg(0))
	case decisions == "":
		return "", errors.New("close: needs --decisions <file>")
	case issue < 0 || pr < 0 || (issue == 0) == (pr == 0):
		return "", errors.New("close: needs --issue or --pr, one of them")
	}
	if repo == "" {
		if repo, err = c.repoOf(cx, decisions); err != nil {
			return "", err
		}
	}
	label, err := c.closeRow(cx, decisions, repo, max(issue, pr))
	if err != nil {
		return "", fmt.Errorf("close: %w", err)
	}
	return fmt.Sprintf("close: closed tab %q", label), nil
}

// closeRow closes the one tab of #n's row and returns its label; an error is
// why nothing was closed.
func (c Commands) closeRow(cx context.Context, decisions, repo string, n int) (string, error) {
	// A missing file reads as an empty board, which would mark no tab the user's.
	if _, err := os.Stat(decisions); err != nil {
		return "", err
	}
	d, err := nilsson.LoadBoard(decisions, sidePath(decisions, ".sessions.json"))
	if err != nil {
		return "", err
	}
	g := c.GitHub(repo)
	done, err := g.Finished(cx, n)
	if err != nil {
		return "", fmt.Errorf("%s could not be read: %w", forgeName(repo), err)
	}
	if !done {
		return "", fmt.Errorf("#%d is unfinished: it is not closed, and no PR of it is merged", n)
	}
	prs, _, err := g.OpenPRs(cx)
	if err != nil && prs == nil {
		return "", fmt.Errorf("%s could not be read: %w", forgeName(repo), err)
	}
	ps := &prSet{prs: prs, read: true}

	machines, err := c.Herdr.Machines(cx)
	if err != nil {
		return "", fmt.Errorf("herdr could not be read: %w", err)
	}
	var found []nilsson.Tab
	var kid nilsson.Kid // of the last one found
	for _, mc := range append([]string{""}, machines...) {
		tabs, err := c.Herdr.Tabs(cx, mc, repo)
		if err != nil {
			return "", fmt.Errorf("herdr could not be read: %w", err)
		}
		for _, t := range tabs {
			k, ok := kidFor(d.Kids, mc, t)
			var kp *nilsson.Kid
			if ok {
				kp = &k
			}
			if rowTab(ps, t.Label, kp, n) {
				found, kid = append(found, t), k
			}
		}
	}
	switch {
	case len(found) == 0:
		return "", fmt.Errorf("#%d has no tab", n)
	case len(found) > 1:
		var names []string
		for _, t := range found {
			names = append(names, strings.TrimSpace(fmt.Sprintf("%s [%d] %s", t.Machine, t.Pos, t.Label)))
		}
		return "", fmt.Errorf("#%d has several tabs, none closed: %s", n, strings.Join(names, ", "))
	}
	t := found[0]
	self := nilsson.NilssonAgent(repo)
	switch {
	case t.Machine != "":
		return "", fmt.Errorf("tab %q is on %s: a tab on another machine is not closed", t.Label, t.Machine)
	case d.IsYours(t):
		return "", fmt.Errorf("tab %q is marked as the user's own", t.Label)
	case strings.EqualFold(t.Label, self) || hasAgent(t.Agents, self):
		return "", fmt.Errorf("tab %q is herr-nilsson's own tab", t.Label)
	}
	// The row is every PR its session holds, and every one of the numbers it goes by.
	var held []gh.OpenPR
	if kid.Name != "" {
		held = (&Model{repo: repo, ov: ovState{doc: &d}}).heldPRs(ps, t.Machine, kid.Name)
	}
	refs, _, _ := splitRefs(t.Label)
	nums := append(allNums(refs), n, kid.Issue)
	for _, p := range ps.prs {
		if p.Number == kid.PR || kid.Branch != "" && p.HeadRefName == kid.Branch ||
			slices.ContainsFunc(held, func(h gh.OpenPR) bool { return h.Number == p.Number }) ||
			slices.ContainsFunc(nums, func(i int) bool { return worksOn(p, i) }) {
			return "", fmt.Errorf("#%d is unfinished: PR #%d is still open", n, p.Number)
		}
	}
	// Last, so that what it reads is as fresh as can be when the tab closes.
	if err := c.safeToClose(cx, t); err != nil {
		return "", fmt.Errorf("tab %q: %w", t.Label, err)
	}
	return t.Label, c.Herdr.CloseTab(cx, "", t.ID)
}

// rowTab reports whether a tab labelled label, running kid, is #n's: its PR is
// n, else its session's issue, else the ticket its label leads with, is n; one
// with neither, whose PR closes n or whose branch or title names it.
func rowTab(ps *prSet, label string, kid *nilsson.Kid, n int) bool {
	pr := tabPR(ps, label, kid)
	switch {
	case pr == n:
		return true
	case kid != nil && kid.Issue != 0:
		return kid.Issue == n
	}
	refs, _ := labelTitle(label, kid)
	if m := firstNum(refs); m != 0 {
		return m == n
	}
	nums := allNums(label)
	if kid != nil {
		nums = append(nums, branchNums(kid.Branch)...)
	}
	if p, ok := ps.open(pr); ok {
		nums = append(append(append(nums, p.Closes...), branchNums(p.HeadRefName)...), allNums(p.Title)...)
	}
	return slices.Contains(nums, n)
}

// safeToClose is why closing this machine's tab t would end something: each of
// its panes is safe by the state its session publishes, else, with none, herdr
// says it neither works nor asks.
func (c Commands) safeToClose(cx context.Context, t nilsson.Tab) error {
	panes, err := c.Herdr.Panes(cx)
	if err != nil {
		return fmt.Errorf("herdr could not be read: %w", err)
	}
	panes = slices.DeleteFunc(panes, func(p nilsson.Pane) bool { return p.TabID != t.ID })
	if len(panes) == 0 {
		return errors.New("herdr lists no pane in it")
	}
	states, err := publishedStates()
	if err != nil {
		return fmt.Errorf("a session's published state cannot be read: %w", err)
	}
	for _, p := range panes {
		live, stale := false, false
		for _, s := range states {
			switch {
			case s.Pane != p.ID:
			case s.running && s.fresh:
				if live = true; !s.Safe {
					return fmt.Errorf("its session is not safe to close: %s", strings.Join(s.Reasons, "; "))
				}
			// What a crashed session left says nothing once no agent is in its pane.
			case s.running || p.Agent != "":
				stale = true
			}
		}
		asks := errors.New("something in it asks the user")
		switch {
		case p.Status == "blocked":
			return asks
		case live:
			continue
		case stale:
			return errors.New("the state its session published is stale")
		case p.Status == "working":
			return errors.New("something in it works")
		case p.Agent != "" && p.Status != "idle" && p.Status != "done":
			return fmt.Errorf("herdr does not know whether its agent works (status %q)", p.Status)
		}
		switch c.Herdr.PanePrompt(cx, p) {
		case nilsson.PromptOpen:
			return asks
		case nilsson.PromptUnknown:
			return errors.New("herdr could not tell whether something in it asks the user")
		}
	}
	return nil
}

// publishedStates is every session's published state. A file that cannot be
// read is an error while the process it is named after runs.
func publishedStates() ([]published, error) {
	dir := filepath.Join(stateDir(), "sessions")
	files, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []published
	for _, f := range files {
		name, ok := strings.CutSuffix(f.Name(), ".json")
		if !ok {
			continue
		}
		var s published
		var at time.Time
		info, err := f.Info()
		if err == nil {
			at = info.ModTime()
			var b []byte
			if b, err = os.ReadFile(filepath.Join(dir, f.Name())); err == nil {
				err = json.Unmarshal(b, &s)
			}
		}
		if err != nil {
			if pid, perr := strconv.Atoi(name); perr == nil && startedAt(pid) != "" {
				return nil, fmt.Errorf("%s: %w", f.Name(), err)
			}
			continue // its process is gone
		}
		s.running = s.Started != "" && startedAt(s.PID) == s.Started
		s.fresh = time.Since(at) < stateStale
		out = append(out, s)
	}
	return out, nil
}
