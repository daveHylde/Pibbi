package nilsson

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"unicode"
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

// A prompt typed at is told by the end of its pane's screen: a helper outside
// the foreground group, another user's process and the pane's own shell are
// not the kernel's to show.
var (
	// secretPrompt is a line that ends as a prompt for a secret, with nothing
	// but a mask after its colon: a typed value never matches.
	secretPrompt = regexp.MustCompile(`(?i)\b(pass(word|phrase|code)|passord|pin(-kode)?|(otp|(one[- ]time|verification)( verification)? code)( code)?)\b` +
		`( (for|of) ([^:]|:\S)*| again)?\s*(\([^()]*\))?\s*:\s*(\([^()]*\))?\s*[*•]*\s*$`)
	enterPrompt = regexp.MustCompile(`(?i)\b(press|hit) [<\[]?(enter|return|any key)\b`)
	pinField    = regexp.MustCompile(`(PIN|Passphrase):? *[_*]`)
)

// screenLines is how much of a pane's screen is read for a typed prompt.
const screenLines = "40"

// asksTyped reports whether a pane's screen ends in a prompt for a secret, a
// "press Enter" or pinentry's box.
func asksTyped(screen string) bool {
	lines := strings.Split(strings.TrimRightFunc(screen, unicode.IsSpace), "\n")
	last := strings.TrimSpace(lines[len(lines)-1])
	switch {
	case secretPrompt.MatchString(last):
		return true
	case enterPrompt.MatchString(last):
		// jest's and vite's hints, vim's and less's own waits
		return !strings.HasPrefix(last, "›") && !strings.HasPrefix(last, "➜") &&
			!strings.Contains(last, "or type command") && !strings.Contains(last, "(press RETURN)")
	}
	return inPinentry(lines)
}

// inPinentry reports whether lines end in pinentry-curses' dialog: the box's
// bottom under its OK button, with a field to type in. After Cancel the shell's
// prompt is drawn over the bottom.
func inPinentry(lines []string) bool {
	n := len(lines)
	if n < 3 || !strings.Contains(lines[n-2], "<OK>") {
		return false
	}
	if b := strings.TrimSpace(lines[n-1]); !strings.HasPrefix(b, "└") && !strings.HasPrefix(b, "+") {
		return false
	}
	for i := n - 3; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		if !strings.HasPrefix(l, "│") && !strings.HasPrefix(l, "|") {
			break
		}
		if pinField.MatchString(l) {
			return true
		}
	}
	return false
}

// screenAsks reads the end of pane id's screen. Only the answer leaves here:
// what the screen says may be secret.
func (h Herdr) screenAsks(ctx context.Context, machine, id string) Prompt {
	// Unwrapped: a narrow pane wraps a long prompt.
	b, err := h.readPane(ctx, machine, id, "--source", "recent-unwrapped", "--lines", screenLines)
	switch {
	case err != nil:
		return PromptUnknown
	case asksTyped(string(b)):
		return PromptOpen
	}
	return PromptNone
}

func (h Herdr) readPane(ctx context.Context, machine, id string, opts ...string) ([]byte, error) {
	args := append([]string{"pane", "read", id}, opts...)
	if machine != "" {
		args = append([]string{"--machine", machine}, args...)
	}
	return h.Run(ctx, args...)
}

// polls reports a wait for any of several inputs. A line editor at its question
// (readline, node) sleeps so, and so does a program waiting for the network, so
// it tells nothing about a prompt.
func polls(wchan string) bool {
	return strings.Contains(wchan, "poll") || strings.Contains(wchan, "select")
}

// ReadPrompts sets Prompt on those of own and others, all on machine (""
// = this one), whose id is in want; a tab it cannot read stays PromptUnknown.
// All of own, the repo's workspace, get Asks: their sessions may have a prompt
// open beside them.
func (h Herdr) ReadPrompts(ctx context.Context, machine string, own, others []Tab, want map[string]bool) {
	var panes map[string][]Pane
	listed := false
	list := func(tab string) []Pane { // one "pane list" for all of them
		if !listed {
			listed = true
			var pl struct {
				Result struct {
					Panes []Pane `json:"panes"`
				} `json:"result"`
			}
			if h.run(ctx, machine, &pl, "pane", "list") == nil {
				panes = map[string][]Pane{}
				for _, p := range pl.Result.Panes {
					panes[p.TabID] = append(panes[p.TabID], p)
				}
			}
		}
		return panes[tab]
	}
	full := func(t *Tab) {
		if t.Status == "blocked" {
			t.Prompt = PromptOpen
			return
		}
		ps := list(t.ID)
		if len(ps) == 0 {
			return
		}
		t.Prompt = PromptNone
		for _, p := range ps {
			if s := h.panePrompt(ctx, machine, p); s == PromptOpen {
				t.Prompt = s
				return
			} else if s == PromptUnknown {
				t.Prompt = s
			}
		}
	}
	beside := func(t *Tab) Prompt {
		if t.Status == "blocked" || len(t.Agents)+len(t.Panes) == 0 {
			return PromptNone
		}
		ps := list(t.ID)
		if panes == nil {
			return PromptUnknown
		}
		out := PromptNone
		for _, p := range ps {
			if p.Agent != "" {
				continue
			}
			if s := h.screenAsks(ctx, machine, p.ID); s == PromptOpen {
				return s
			} else if s == PromptUnknown {
				out = s
			}
		}
		return out
	}
	for i := range own {
		if t := &own[i]; want[t.ID] {
			full(t)
			t.Asks = PromptNone // its row goes by Prompt
		} else {
			t.Asks = beside(t)
		}
	}
	for i := range others {
		if t := &others[i]; want[t.ID] {
			full(t)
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
		b, err := h.readPane(ctx, machine, p.ID, "--source", "visible")
		if err != nil {
			return PromptUnknown
		}
		return screenPrompt(string(b))
	}
	if h.screenAsks(ctx, machine, p.ID) == PromptOpen {
		return PromptOpen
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
