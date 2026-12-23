package nilsson

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

// Prompt is whether something in a tab is open for the user to answer.
type Prompt int

const (
	PromptUnknown Prompt = iota // not read, or not readable
	PromptOpen                  // a question, a dialog, or a program reading typed input
	PromptNone                  // every pane was read and none asks for anything
)

// dialogFoot is the key line of pi's own dialogs (select, confirm, input,
// editor), which pi does not report to herdr as blocked.
var dialogFoot = regexp.MustCompile(`\S (select|submit) .*\S cancel\b`)

// dialogFootLines is how far up a pane's screen that line can sit: pi draws its
// status lines and extension widgets below it.
const dialogFootLines = 8

// ttyWait is where the kernel holds a process that reads a line from its
// terminal (n_tty_read).
const ttyWait = "wait_woken"

// polls reports a wait for any of several inputs. A line editor at its question
// (readline, node) sleeps so, and so does a program waiting for the network, so
// it tells nothing about a prompt.
func polls(wchan string) bool {
	return strings.Contains(wchan, "poll") || strings.Contains(wchan, "select")
}

// ReadPrompts sets Prompt on those of tabs, all on machine ("" = this one),
// whose id is in want. A tab it cannot read stays PromptUnknown.
func (h Herdr) ReadPrompts(ctx context.Context, machine string, tabs []Tab, want map[string]bool) {
	var panes map[string][]Pane
	for i := range tabs {
		t := &tabs[i]
		switch {
		case !want[t.ID]:
			continue
		case t.Status == "blocked":
			t.Prompt = PromptOpen
			continue
		}
		if panes == nil {
			var pl struct {
				Result struct {
					Panes []Pane `json:"panes"`
				} `json:"result"`
			}
			if h.run(ctx, machine, &pl, "pane", "list") != nil {
				return
			}
			panes = map[string][]Pane{}
			for _, p := range pl.Result.Panes {
				panes[p.TabID] = append(panes[p.TabID], p)
			}
		}
		if len(panes[t.ID]) == 0 {
			continue
		}
		t.Prompt = PromptNone
		for _, p := range panes[t.ID] {
			if s := h.panePrompt(ctx, machine, p); s == PromptOpen {
				t.Prompt = s
				break
			} else if s == PromptUnknown {
				t.Prompt = s
			}
		}
	}
}

// Pane is one herdr pane: the agent it runs ("" = none) and herdr's status of it.
type Pane struct {
	ID     string `json:"pane_id"`
	TabID  string `json:"tab_id"`
	Agent  string `json:"agent"`
	Status string `json:"agent_status"`
}

// Panes lists this machine's panes.
func (h Herdr) Panes(ctx context.Context) ([]Pane, error) {
	var pl struct {
		Result struct {
			Panes []Pane `json:"panes"`
		} `json:"result"`
	}
	err := h.run(ctx, "", &pl, "pane", "list")
	return pl.Result.Panes, err
}

// PanePrompt is whether pane p of this machine has something open for the user.
func (h Herdr) PanePrompt(ctx context.Context, p Pane) Prompt { return h.panePrompt(ctx, "", p) }

// AgentPrompt is whether the agent's pane id on machine, with herdr's status,
// has something open for the user: text typed there now would answer it.
func (h Herdr) AgentPrompt(ctx context.Context, machine, id, status string) Prompt {
	return h.panePrompt(ctx, machine, Pane{ID: id, Agent: "agent", Status: status})
}

func (h Herdr) panePrompt(ctx context.Context, machine string, p Pane) Prompt {
	if p.Status == "blocked" {
		return PromptOpen
	}
	if p.Agent != "" {
		args := []string{"pane", "read", p.ID, "--source", "visible"}
		if machine != "" {
			args = append([]string{"--machine", machine}, args...)
		}
		b, err := h.Run(ctx, args...)
		if err != nil {
			return PromptUnknown
		}
		return screenPrompt(string(b))
	}
	var pi struct {
		Result struct {
			Info *struct {
				Shell int `json:"shell_pid"`
				Procs []struct {
					PID  int      `json:"pid"`
					Argv []string `json:"argv"`
				} `json:"foreground_processes"`
			} `json:"process_info"`
		} `json:"result"`
	}
	if h.run(ctx, machine, &pi, "pane", "process-info", "--pane", p.ID) != nil || pi.Result.Info == nil {
		return PromptUnknown
	}
	out := PromptNone
	for _, pr := range pi.Result.Info.Procs {
		if pr.PID == pi.Result.Info.Shell && bareShell(pr.Argv) {
			continue // a shell at its own prompt asks for nothing
		}
		if machine != "" {
			return PromptUnknown // another machine's kernel cannot be asked
		}
		wchan := h.Wchan
		if wchan == nil {
			wchan = procWchan
		}
		switch w, err := wchan(pr.PID); {
		case err != nil || polls(w):
			out = PromptUnknown
		case w == ttyWait:
			return PromptOpen
		}
	}
	return out
}

// screenPrompt reads an agent's screen: one of pi's dialogs is open when its
// key line is among the last lines.
func screenPrompt(s string) Prompt {
	n := 0
	lines := strings.Split(s, "\n")
	for i := len(lines) - 1; i >= 0 && n < dialogFootLines; i-- {
		if strings.TrimSpace(lines[i]) == "" {
			continue
		}
		n++
		if dialogFoot.MatchString(lines[i]) {
			return PromptOpen
		}
	}
	return PromptNone
}

// bareShell reports whether argv is a shell started with options only, not
// with a script or a command.
func bareShell(argv []string) bool {
	if len(argv) == 0 {
		return false
	}
	switch strings.TrimPrefix(filepath.Base(argv[0]), "-") {
	case "sh", "bash", "zsh", "fish", "dash", "ksh", "nu":
	default:
		return false
	}
	for _, a := range argv[1:] {
		if !strings.HasPrefix(a, "-") || (!strings.HasPrefix(a, "--") && strings.Contains(a, "c")) {
			return false
		}
	}
	return true
}

// procWchan is the kernel function pid sleeps in. The kernel hides it for
// another user's process (sudo), which is an error here.
func procWchan(pid int) (string, error) {
	dir := fmt.Sprintf("/proc/%d", pid)
	st, err := os.Stat(dir)
	if err != nil {
		return "", err
	}
	if s, ok := st.Sys().(*syscall.Stat_t); !ok || int(s.Uid) != os.Getuid() {
		return "", fmt.Errorf("%s: another user's process", dir)
	}
	b, err := os.ReadFile(filepath.Join(dir, "wchan"))
	return string(b), err
}
