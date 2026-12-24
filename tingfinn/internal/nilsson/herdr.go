package nilsson

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

// Herdr runs the herdr CLI; Run and Wchan are swapped in tests.
type Herdr struct {
	Run   func(ctx context.Context, args ...string) ([]byte, error)
	Wchan func(pid int) (string, error) // the kernel function a process sleeps in; nil = /proc
}

// ExecHerdr runs the real herdr binary.
func ExecHerdr(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "herdr", args...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		if msg := strings.TrimSpace(errb.String()); msg != "" {
			return nil, fmt.Errorf("herdr %s: %w: %s", strings.Join(args, " "), err, msg)
		}
		return nil, fmt.Errorf("herdr %s: %w", strings.Join(args, " "), err)
	}
	return out.Bytes(), nil
}

// Tab is one herdr tab, in the repo's workspace unless Workspace is set.
type Tab struct {
	Machine string // "" = this machine
	ID      string // herdr tab id, for tab focus
	Pos     int    // [N] position shown in the tab label
	Label   string // label without the "[N] " prefix
	Status  string // agent_status: working, idle, done, …
	Agents  []string
	Panes   []string // the panes its agents run in
	// Workspace names the workspace of a tab outside the repo's ("[2] docs");
	// "" = the repo's own.
	Workspace string
	Prompt    Prompt // whether it asks the user something; read only for the tabs ReadPrompts was given
	Asks      bool   // a pane beside its agent shows a typed prompt; set only for the tabs not read for Prompt
}

// FindTab is the tab whose herdr id is exactly label, else the one labelled
// label (any case), else the one an agent of that name runs in: pi renames a tab
// after its session title. nil when none is.
func FindTab(tabs []Tab, label string) *Tab {
	for _, t := range tabs {
		if t.ID == label {
			return &t
		}
	}
	for _, t := range tabs {
		if strings.EqualFold(t.Label, label) {
			return &t
		}
	}
	for _, t := range tabs {
		for _, a := range t.Agents {
			if strings.EqualFold(a, label) {
				return &t
			}
		}
	}
	return nil
}

// Named reports whether name names t, as FindTab matches it.
func (t Tab) Named(name string) bool { return FindTab([]Tab{t}, name) != nil }

// RepoName is the name of repo ("owner/name", or with its host) without them.
func RepoName(repo string) string { return repo[strings.LastIndex(repo, "/")+1:] }

// NilssonAgent is the agent name herr-nilsson runs under for repo ("owner/name"),
// lowercased because herdr agent names are [a-z][a-z0-9_-]*.
func NilssonAgent(repo string) string {
	return "herr-nilsson-" + strings.ToLower(RepoName(repo))
}

func (h Herdr) run(ctx context.Context, machine string, out any, args ...string) error {
	if machine != "" {
		args = append([]string{"--machine", machine}, args...)
	}
	b, err := h.Run(ctx, args...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, out); err != nil {
		return fmt.Errorf("herdr %s: parse: %w", strings.Join(args, " "), err)
	}
	return nil
}

// Machines lists the enabled remote machine labels.
func (h Herdr) Machines(ctx context.Context) ([]string, error) {
	var ms []struct {
		Label   string `json:"label"`
		Enabled bool   `json:"enabled"`
	}
	if err := h.run(ctx, "", &ms, "machine", "list", "--json"); err != nil {
		return nil, err
	}
	var out []string
	for _, m := range ms {
		if m.Enabled {
			out = append(out, m.Label)
		}
	}
	return out, nil
}

type herdrAgent struct {
	Name        string `json:"name"`
	TabID       string `json:"tab_id"`
	PaneID      string `json:"pane_id"`
	WorkspaceID string `json:"workspace_id"`
}

var labelPos = regexp.MustCompile(`^\[(\d+)\]\s*`)

// splitLabel splits herdr's "[N] label" into N and label.
func splitLabel(s string) (int, string) {
	m := labelPos.FindStringSubmatch(s)
	if m == nil {
		return 0, s
	}
	n, _ := strconv.Atoi(m[1])
	return n, s[len(m[0]):]
}

// Tabs lists the tabs of repo's workspace on machine ("" = this one), in tab
// order. The workspace is the one herr-nilsson-<repo> runs in, else the one
// labelled with the repo's name; none found is no tabs, not an error.
func (h Herdr) Tabs(ctx context.Context, machine, repo string) ([]Tab, error) {
	var al struct {
		Result struct {
			Agents []herdrAgent `json:"agents"`
		} `json:"result"`
	}
	if err := h.run(ctx, machine, &al, "agent", "list"); err != nil {
		return nil, err
	}
	ws := ""
	for _, a := range al.Result.Agents {
		if strings.EqualFold(a.Name, NilssonAgent(repo)) {
			ws = a.WorkspaceID
		}
	}
	if ws == "" {
		var wl struct {
			Result struct {
				Workspaces []struct {
					ID    string `json:"workspace_id"`
					Label string `json:"label"`
				} `json:"workspaces"`
			} `json:"result"`
		}
		if err := h.run(ctx, machine, &wl, "workspace", "list"); err != nil {
			return nil, err
		}
		name := RepoName(repo)
		for _, w := range wl.Result.Workspaces {
			if _, l := splitLabel(w.Label); strings.EqualFold(l, name) {
				ws = w.ID
				break
			}
		}
	}
	if ws == "" {
		return nil, nil
	}
	var tl struct {
		Result struct {
			Tabs []struct {
				ID     string `json:"tab_id"`
				Label  string `json:"label"`
				Status string `json:"agent_status"`
			} `json:"tabs"`
		} `json:"result"`
	}
	if err := h.run(ctx, machine, &tl, "tab", "list", "--workspace", ws); err != nil {
		return nil, err
	}
	var out []Tab
	for i, t := range tl.Result.Tabs {
		pos, label := splitLabel(t.Label)
		if pos == 0 {
			pos = i + 1
		}
		tab := Tab{Machine: machine, ID: t.ID, Pos: pos, Label: label, Status: t.Status}
		for _, a := range al.Result.Agents {
			if a.TabID != t.ID {
				continue
			}
			if a.PaneID != "" {
				tab.Panes = append(tab.Panes, a.PaneID)
			}
			if a.Name != "" {
				tab.Agents = append(tab.Agents, a.Name)
			}
		}
		out = append(out, tab)
	}
	return out, nil
}

// OtherTabs lists the tabs of machine ("" = this one) that are not in own, the
// repo's workspace: a tab the user acts in may sit in another workspace.
func (h Herdr) OtherTabs(ctx context.Context, machine string, own []Tab) ([]Tab, error) {
	var al struct {
		Result struct {
			Agents []herdrAgent `json:"agents"`
		} `json:"result"`
	}
	var wl struct {
		Result struct {
			Workspaces []struct {
				ID     string `json:"workspace_id"`
				Label  string `json:"label"`
				Number int    `json:"number"`
			} `json:"workspaces"`
		} `json:"result"`
	}
	var tl struct {
		Result struct {
			Tabs []struct {
				ID          string `json:"tab_id"`
				WorkspaceID string `json:"workspace_id"`
				Label       string `json:"label"`
				Status      string `json:"agent_status"`
			} `json:"tabs"`
		} `json:"result"`
	}
	if err := h.run(ctx, machine, &al, "agent", "list"); err != nil {
		return nil, err
	}
	if err := h.run(ctx, machine, &wl, "workspace", "list"); err != nil {
		return nil, err
	}
	if err := h.run(ctx, machine, &tl, "tab", "list"); err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, w := range wl.Result.Workspaces {
		n, label := splitLabel(w.Label)
		if n == 0 {
			n = w.Number
		}
		names[w.ID] = fmt.Sprintf("[%d] %s", n, label)
	}
	ours := map[string]bool{}
	for _, t := range own {
		ours[t.ID] = true
	}
	nth := map[string]int{} // tabs seen per workspace
	var out []Tab
	for _, t := range tl.Result.Tabs {
		nth[t.WorkspaceID]++
		if ours[t.ID] {
			continue
		}
		pos, label := splitLabel(t.Label)
		if pos == 0 {
			pos = nth[t.WorkspaceID]
		}
		tab := Tab{Machine: machine, ID: t.ID, Pos: pos, Label: label, Status: t.Status, Workspace: names[t.WorkspaceID]}
		if tab.Workspace == "" {
			tab.Workspace = t.WorkspaceID
		}
		for _, a := range al.Result.Agents {
			if a.TabID != t.ID {
				continue
			}
			if a.PaneID != "" {
				tab.Panes = append(tab.Panes, a.PaneID)
			}
			if a.Name != "" {
				tab.Agents = append(tab.Agents, a.Name)
			}
		}
		out = append(out, tab)
	}
	return out, nil
}

// Focus focuses a tab on this machine.
func (h Herdr) Focus(ctx context.Context, tabID string) error {
	_, err := h.Run(ctx, "tab", "focus", tabID)
	return err
}

// CloseTab closes a tab on machine ("" = this one).
func (h Herdr) CloseTab(ctx context.Context, machine, tabID string) error {
	args := []string{"tab", "close", tabID}
	if machine != "" {
		args = append([]string{"--machine", machine}, args...)
	}
	_, err := h.Run(ctx, args...)
	return err
}

// Prompt submits text to agent on machine ("" = this one).
func (h Herdr) Prompt(ctx context.Context, machine, agent, text string) error {
	args := []string{"agent", "prompt", agent, text}
	if machine != "" {
		args = append([]string{"--machine", machine}, args...)
	}
	_, err := h.Run(ctx, args...)
	return err
}

// Notify shows a desktop notification on this machine with herdr's request sound.
func (h Herdr) Notify(ctx context.Context, title, body string) error {
	_, err := h.Run(ctx, "notification", "show", title, "--body", body, "--sound", "request")
	return err
}
