package gh

import (
	"context"
	"errors"
	"strconv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
)

var _ forge.Board = (*Client)(nil)

const projectsQuery = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){` +
	`projectsV2(first:20,orderBy:{field:NUMBER,direction:ASC}){nodes{number closed}}}}`

const boardQuery = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){` +
	`issueFields(first:50){nodes{... on IssueFieldSingleSelect{name}}} ` +
	// A project is never asked for one field by name, which fails on some boards: its fields are listed.
	`projectV2(number:$number){fields(first:50){nodes{... on ProjectV2SingleSelectField{name}}} items(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{` +
	`fieldValueByName(name:"Priority"){... on ProjectV2ItemFieldSingleSelectValue{name}} content{... on Issue{` +
	`number title state repository{nameWithOwner} parent{number} subIssuesSummary{total completed} ` +
	`labels(first:100){nodes{name}} blockedBy(first:50){nodes{number state repository{nameWithOwner}}} subIssues(first:50){nodes{number title state ` +
	`issueFieldValues(first:20){nodes{... on IssueFieldSingleSelectValue{name field{... on IssueFieldSingleSelect{name}}}}}}} ` +
	`issueFieldValues(first:20){nodes{... on IssueFieldSingleSelectValue{name field{... on IssueFieldSingleSelect{name}}}}}}}}}}}}`

type labels struct {
	Nodes []struct {
		Name string `json:"name"`
	} `json:"nodes"`
}

// names is the label names; nil for none.
func (l labels) names() []string {
	var out []string
	for _, n := range l.Nodes {
		out = append(out, n.Name)
	}
	return out
}

type boardIssue struct {
	Number     int    `json:"number"`
	Title      string `json:"title"`
	State      string `json:"state"`
	Repository struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
	Parent *struct {
		Number int `json:"number"`
	} `json:"parent"`
	SubIssuesSummary struct {
		Total     int `json:"total"`
		Completed int `json:"completed"`
	} `json:"subIssuesSummary"`
	Labels    labels `json:"labels"`
	BlockedBy struct {
		Nodes []struct {
			Number     int    `json:"number"`
			State      string `json:"state"`
			Repository struct {
				NameWithOwner string `json:"nameWithOwner"`
			} `json:"repository"`
		} `json:"nodes"`
	} `json:"blockedBy"`
	SubIssues struct {
		Nodes []struct {
			Number           int         `json:"number"`
			Title            string      `json:"title"`
			State            string      `json:"state"`
			IssueFieldValues fieldValues `json:"issueFieldValues"`
		} `json:"nodes"`
	} `json:"subIssues"`
	IssueFieldValues fieldValues `json:"issueFieldValues"`
}

type fieldValues struct {
	Nodes []struct {
		Name  string `json:"name"`
		Field struct {
			Name string `json:"name"`
		} `json:"field"`
	} `json:"nodes"`
}

// priority is the issue field Priority's value; "" when unset.
func (v fieldValues) priority() string {
	for _, n := range v.Nodes {
		if n.Field.Name == "Priority" {
			return n.Name
		}
	}
	return ""
}

// fields is a list of issue or project fields.
type fields struct {
	Nodes []struct {
		Name string `json:"name"`
	} `json:"nodes"`
}

func (f fields) priority() bool {
	for _, n := range f.Nodes {
		if n.Name == "Priority" {
			return true
		}
	}
	return false
}

// PriorityBoard reads the project's issue items, in pages of 100: each of
// this repo's issues with its Priority (the issue field, else the project's
// field of that name), parent and sub-issue progress, then the sub-issues not on the project, from their parents.
func (c *Client) PriorityBoard(ctx context.Context) ([]forge.Issue, error) {
	if c.Project == 0 {
		n, err := c.boardProject(ctx)
		if err != nil {
			return nil, err
		}
		c.Project = n
	}
	out := []forge.Issue{} // read, even when empty
	at := map[int]int{}    // issue → its index in out
	add := func(i forge.Issue) {
		at[i.Number] = len(out)
		out = append(out, i)
	}
	var subs []forge.Issue
	after := ""
	for {
		var data struct {
			Repository struct {
				IssueFields fields `json:"issueFields"`
				ProjectV2   *struct {
					Fields fields `json:"fields"`
					Items  struct {
						PageInfo struct {
							HasNextPage bool   `json:"hasNextPage"`
							EndCursor   string `json:"endCursor"`
						} `json:"pageInfo"`
						Nodes []struct {
							FieldValueByName *struct {
								Name string `json:"name"`
							} `json:"fieldValueByName"`
							Content *boardIssue `json:"content"`
						} `json:"nodes"`
					} `json:"items"`
				} `json:"projectV2"`
			} `json:"repository"`
		}
		vars := []string{"-F", "number=" + strconv.Itoa(c.Project)}
		if after != "" {
			vars = append(vars, "-f", "after="+after)
		}
		if err := c.graphQL(ctx, boardQuery, &data, vars...); err != nil {
			return nil, err
		}
		p := data.Repository.ProjectV2
		if p == nil {
			return nil, errors.New("project " + strconv.Itoa(c.Project) + " not found for " + c.Repo)
		}
		field := data.Repository.IssueFields.priority() || p.Fields.priority()
		for _, n := range p.Items.Nodes {
			b := n.Content
			if b == nil || b.Number == 0 || c.Repo != "" && b.Repository.NameWithOwner != c.Repo {
				continue
			}
			i := forge.Issue{Number: b.Number, Title: b.Title, Open: b.State == "OPEN", PriorityField: field,
				Done: b.SubIssuesSummary.Completed, Total: b.SubIssuesSummary.Total, Labels: b.Labels.names()}
			if b.Parent != nil {
				i.Parent = b.Parent.Number
			}
			for _, o := range b.BlockedBy.Nodes {
				if o.State != "OPEN" {
					continue
				}
				ref := "#" + strconv.Itoa(o.Number)
				if o.Repository.NameWithOwner != b.Repository.NameWithOwner {
					ref = o.Repository.NameWithOwner + ref
				}
				i.Blockers = append(i.Blockers, ref)
			}
			i.Priority = b.IssueFieldValues.priority()
			if v := n.FieldValueByName; i.Priority == "" && v != nil {
				i.Priority = v.Name
			}
			for _, s := range b.SubIssues.Nodes {
				i.Subs = append(i.Subs, s.Number)
				subs = append(subs, forge.Issue{Number: s.Number, Title: s.Title, Open: s.State == "OPEN", Parent: b.Number,
					Priority: s.IssueFieldValues.priority(), PriorityField: field})
			}
			add(i)
		}
		if !p.Items.PageInfo.HasNextPage || p.Items.PageInfo.EndCursor == "" {
			break
		}
		after = p.Items.PageInfo.EndCursor
	}
	for _, s := range subs {
		if _, ok := at[s.Number]; !ok {
			add(s)
		}
	}
	return out, nil
}

// boardProject is the repo's lowest-numbered open linked project.
func (c *Client) boardProject(ctx context.Context) (int, error) {
	var data struct {
		Repository struct {
			ProjectsV2 struct {
				Nodes []struct {
					Number int  `json:"number"`
					Closed bool `json:"closed"`
				} `json:"nodes"`
			} `json:"projectsV2"`
		} `json:"repository"`
	}
	if err := c.graphQL(ctx, projectsQuery, &data); err != nil {
		return 0, err
	}
	for _, p := range data.Repository.ProjectsV2.Nodes {
		if !p.Closed {
			return p.Number, nil
		}
	}
	return 0, errors.New("no open project linked to " + c.Repo + " (--project picks one)")
}
