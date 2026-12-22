package nilsson

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

const piDialog = " Step 2 failed. Run this fix step?\n\n → OK\n   Abort\n\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n\n─────\n opus-5-6  113k/150k\n\n"

func TestReadPrompts(t *testing.T) {
	proc := func(argv string) string {
		return `{"result":{"process_info":{"shell_pid":7,"foreground_processes":[` + argv + `]}}}`
	}
	for _, c := range []struct {
		name, machine, status, panes, read, info, wchan string
		wchanErr                                        error
		want                                            Prompt
	}{
		{name: "blocked tab", status: "blocked", want: PromptOpen},
		{name: "blocked pane", panes: `{"pane_id":"p","tab_id":"t","agent":"pi","agent_status":"blocked"}`, want: PromptOpen},
		{name: "agent at work", panes: `{"pane_id":"p","tab_id":"t","agent":"pi"}`, read: "the enter key\nworking", want: PromptNone},
		{name: "pi's own dialog", panes: `{"pane_id":"p","tab_id":"t","agent":"pi","agent_status":"working"}`, read: piDialog, want: PromptOpen},
		{name: "an old dialog scrolled up", panes: `{"pane_id":"p","tab_id":"t","agent":"pi"}`, read: piDialog + strings.Repeat("x\n", 9), want: PromptNone},
		{name: "a script reads an answer", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":8,"argv":["bash","w.sh"]}`), wchan: "wait_woken", want: PromptOpen},
		{name: "a line editor's question", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":8,"argv":["python3","w.py"]}`), wchan: "poll_schedule_timeout.constprop.0", want: PromptUnknown},
		{name: "a program in select", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":8,"argv":["x"]}`), wchan: "do_select", want: PromptUnknown},
		{name: "node's question", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":8,"argv":["node","w.js"]}`), wchan: "ep_poll", want: PromptUnknown},
		{name: "a script at work", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":8,"argv":["bash","w.sh"]}`), wchan: "do_wait", want: PromptNone},
		{name: "the pane's own command reads", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":7,"argv":["bash","-c","read x"]}`), wchan: "wait_woken", want: PromptOpen},
		{name: "an idle shell", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":7,"argv":["-zsh"]}`), wchan: "wait_woken", want: PromptNone},
		{name: "another user's process", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":8,"argv":["sudo","x"]}`), wchanErr: errors.New("not ours"), want: PromptUnknown},
		{name: "another machine's script", machine: "box", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":8,"argv":["bash","w.sh"]}`), want: PromptUnknown},
		{name: "another machine's idle shell", machine: "box", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":7,"argv":["/usr/bin/bash"]}`), want: PromptNone},
		{name: "one of two panes", panes: `{"pane_id":"a","tab_id":"t","agent":"pi"},{"pane_id":"p","tab_id":"t"}`, read: "x", info: proc(`{"pid":8,"argv":["ssh"]}`), wchan: "wait_woken", want: PromptOpen},
		{name: "a pane herdr cannot read", panes: `{"pane_id":"p","tab_id":"t"}`, info: `{}`, want: PromptUnknown},
		{name: "another machine's dialog", machine: "box", panes: `{"pane_id":"p","tab_id":"t","agent":"pi"}`, read: piDialog, want: PromptOpen},
		{name: "a screen herdr cannot read", panes: `{"pane_id":"p","tab_id":"t","agent":"pi"}`, read: "fail", want: PromptUnknown},
		{name: "panes herdr cannot list", panes: "fail", want: PromptUnknown},
		{name: "a program without arguments", panes: `{"pane_id":"p","tab_id":"t"}`, info: proc(`{"pid":7,"argv":[]}`), wchan: "do_wait", want: PromptNone},
		{name: "no panes listed", want: PromptUnknown},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := Herdr{
				Run: func(_ context.Context, args ...string) ([]byte, error) {
					j := strings.Join(args, " ")
					if c.machine != "" {
						var ok bool
						if j, ok = strings.CutPrefix(j, "--machine "+c.machine+" "); !ok {
							t.Errorf("ran %q on this machine", j)
						}
					}
					switch {
					case j == "pane list" && c.panes == "fail", strings.HasPrefix(j, "pane read ") && c.read == "fail":
						return nil, errors.New("herdr failed")
					case j == "pane list":
						return []byte(`{"result":{"panes":[` + c.panes + `]}}`), nil
					case strings.HasPrefix(j, "pane read "):
						return []byte(c.read), nil
					}
					return []byte(c.info), nil
				},
				Wchan: func(int) (string, error) { return c.wchan, c.wchanErr },
			}
			tabs := []Tab{{ID: "t", Status: c.status}, {ID: "other"}}
			h.ReadPrompts(context.Background(), c.machine, tabs, map[string]bool{"t": true})
			if tabs[0].Prompt != c.want || tabs[1].Prompt != PromptUnknown {
				t.Errorf("prompts = %v, %v, want %v and unknown", tabs[0].Prompt, tabs[1].Prompt, c.want)
			}
		})
	}
}

func TestBareShell(t *testing.T) {
	for argv, want := range map[string]bool{"": false, "bash": true, "-zsh": true, "/bin/bash -l": true, "fish --login": true, "bash -lc x": false, "bash x.sh": false, "k9s": false} {
		if got := bareShell(strings.Fields(argv)); got != want {
			t.Errorf("bareShell(%q) = %v", argv, got)
		}
	}
}

// Without a Wchan of its own, Herdr asks /proc.
func TestReadPromptsAsksProc(t *testing.T) {
	h := Herdr{Run: func(_ context.Context, args ...string) ([]byte, error) {
		if args[1] == "list" {
			return []byte(`{"result":{"panes":[{"pane_id":"p","tab_id":"t"}]}}`), nil
		}
		return []byte(`{"result":{"process_info":{"shell_pid":7,"foreground_processes":[{"pid":-1,"argv":["x"]}]}}}`), nil
	}}
	tabs := []Tab{{ID: "t"}}
	h.ReadPrompts(context.Background(), "", tabs, map[string]bool{"t": true})
	if tabs[0].Prompt != PromptUnknown {
		t.Errorf("prompt = %v for a process that is gone", tabs[0].Prompt)
	}
}

// The kernel's word for it, on a real terminal: a script at its question reads
// the terminal, a sleeping one does not.
func TestProcWchanTellsAReadFromWork(t *testing.T) {
	if _, err := os.Stat("/proc/self/wchan"); err != nil {
		t.Skip("no /proc/<pid>/wchan here")
	}
	if _, err := exec.LookPath("script"); err != nil {
		t.Skip("no script(1)")
	}
	if b, _ := os.ReadFile("/proc/1/comm"); len(b) == 0 {
		t.Skip("no /proc")
	}
	run := func(cmd string) string {
		dir := t.TempDir()
		c := exec.Command("script", "-qec", "echo $$ > "+dir+"/pid; "+cmd, "/dev/null")
		in, err := c.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := c.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() { in.Close(); _ = c.Process.Kill(); _ = c.Wait() }()
		var last string
		for range 40 {
			time.Sleep(50 * time.Millisecond)
			b, _ := os.ReadFile(dir + "/pid")
			var pid int
			for _, r := range strings.TrimSpace(string(b)) {
				pid = pid*10 + int(r-'0')
			}
			if pid == 0 {
				continue
			}
			if last, err = procWchan(pid); err == nil && last == ttyWait {
				return last
			}
		}
		return last
	}
	if w := run("read x"); w != ttyWait {
		if w == "" || w == "0" {
			t.Skip("the kernel hides wchan here")
		}
		t.Errorf("a script reading its terminal sleeps in %q, want %q", w, ttyWait)
	}
	if w := run("sleep 5; :"); w == ttyWait {
		t.Error("a script waiting for a command looks like a prompt")
	}
	if _, err := procWchan(-1); err == nil {
		t.Error("read a process that does not exist")
	}
	if _, err := procWchan(1); os.Getuid() != 0 && err == nil {
		t.Error("read another user's process")
	}
}

func TestAgentPrompt(t *testing.T) {
	h := Herdr{Run: func(context.Context, ...string) ([]byte, error) { return nil, errors.New("gone") }}
	if got := h.AgentPrompt(context.Background(), "", "p", "idle"); got != PromptUnknown {
		t.Errorf("prompt = %v for a screen that cannot be read", got)
	}
}
