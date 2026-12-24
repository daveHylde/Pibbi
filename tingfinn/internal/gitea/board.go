package gitea

import (
	"context"
	"slices"
	"strconv"
	"strings"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
)

type linked struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	State  string `json:"state"`
	URL    string `json:"url"`
}

type boardIssue struct {
	Number    int     `json:"number"`
	Title     string  `json:"title"`
	URL       string  `json:"url"`
	Labels    []label `json:"labels"`
	BlockedBy struct {
		Nodes []linked `json:"nodes"`
	} `json:"blockedBy"`
	SubIssues struct {
		Nodes []linked `json:"nodes"`
	} `json:"subIssues"`
}

// priorityLabel is the level a label stands for; "" for any other label.
func priorityLabel(name string) string {
	if level, ok := strings.CutPrefix(strings.ToLower(name), "priority:"); ok {
		for _, l := range forge.Levels {
			if strings.EqualFold(l, level) {
				return l
			}
		}
	}
	return ""
}

// PriorityBoard reads every open issue, its Priority from its `priority:` label,
// then the closed tickets of the open specs. Gitea has no sub-issues: forge
// reads them from a spec's dependencies, one request per issue, so a ticket's
// parent is taken from its spec's rather than asked for.
func (c *Client) PriorityBoard(ctx context.Context) ([]forge.Issue, error) {
	var listed []boardIssue
	if err := c.read(ctx, &listed, "issue", "list", "--state", "open", "--limit", "1000", "--json", "number,title,url,labels,blockedBy,subIssues"); err != nil {
		return nil, err
	}
	var labels []label
	if err := c.read(ctx, &labels, "label", "list", "--limit", "1000", "--json", "name"); err != nil {
		return nil, err
	}
	// Oldest first, as a project lists what was added to it.
	slices.SortFunc(listed, func(a, b boardIssue) int { return a.Number - b.Number })
	field := slices.ContainsFunc(labels, func(l label) bool { return priorityLabel(l.Name) != "" })

	out := []forge.Issue{} // read, even when empty
	at := map[int]int{}    // issue → its index in out
	for _, n := range listed {
		i := forge.Issue{Number: n.Number, Title: n.Title, Open: true, PriorityField: field, Total: len(n.SubIssues.Nodes)}
		for _, l := range n.Labels {
			level := priorityLabel(l.Name)
			if level == "" {
				i.Labels = append(i.Labels, l.Name)
			} else if i.Priority == "" || slices.Index(forge.Levels, level) < slices.Index(forge.Levels, i.Priority) {
				i.Priority = level
			}
		}
		here, _, _ := strings.Cut(n.URL, "/issues/")
		for _, b := range n.BlockedBy.Nodes {
			if b.State != "OPEN" {
				continue
			}
			ref := "#" + strconv.Itoa(b.Number)
			if there, _, _ := strings.Cut(b.URL, "/issues/"); there != here {
				parts := strings.Split(there, "/")
				ref = strings.Join(parts[max(len(parts)-2, 0):], "/") + ref
			}
			i.Blockers = append(i.Blockers, ref)
		}
		for _, s := range n.SubIssues.Nodes {
			i.Subs = append(i.Subs, s.Number)
			if s.State != "OPEN" {
				i.Done++
			}
		}
		at[i.Number] = len(out)
		out = append(out, i)
	}
	for _, n := range listed {
		for _, s := range n.SubIssues.Nodes {
			if k, ok := at[s.Number]; ok {
				out[k].Parent = n.Number
				continue
			}
			at[s.Number] = len(out)
			out = append(out, forge.Issue{Number: s.Number, Title: s.Title, Open: s.State == "OPEN", Parent: n.Number, PriorityField: field, OffBoard: true})
		}
	}
	return out, nil
}
