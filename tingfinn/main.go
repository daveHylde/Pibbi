// Command tingfinn is a repo's work board: its agent sessions and subagents,
// open PRs and who owns them, merge train and what waits on you, live in one
// terminal screen; `tingfinn snapshot` prints it once.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/dash"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/train"
)

func main() {
	args := os.Args[1:]
	snapshot := len(args) > 0 && args[0] == "snapshot"
	if snapshot {
		args = args[1:]
	}
	fs := flag.NewFlagSet("tingfinn", flag.ExitOnError)
	fs.Usage = func() {
		fmt.Fprintln(fs.Output(), "usage: tingfinn [snapshot] [flags]\n\nsnapshot prints the board once as Markdown and exits.")
		fs.PrintDefaults()
	}
	repo := fs.String("repo", "", "repository as owner/name (default: the current directory's)")
	decisions := fs.String("decisions", "", "herr-nilsson's decisions file (schema: README.md)") // coverage-ignore: main has no test; dash tests drive both paths through New
	sessions := fs.String("sessions", "", "the dispatcher's sessions file (schema: README.md)")  // coverage-ignore: main has no test; dash tests drive both paths through New
	script := fs.String("train", "", "merge-train.sh to run as this board's child, reporting to lille-gubben (run from the repo's checkout)")
	capacity := fs.String("capacity", "", "lille-gubben's capacity.sh: show the machine's capacity line on the board")
	remind := fs.Duration("remind", dash.DefaultRemind, "re-ping the user about the top waiting item this often; 0 = never")
	_ = fs.Parse(args)

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	name, err := gh.New(gh.ExecRunner{}, *repo).ResolveRepo(ctx)
	cancel()
	if err == nil && name == "" {
		err = fmt.Errorf("empty repository name")
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "tingfinn: cannot resolve repository: %v\n(run inside a GitHub repo or pass --repo owner/name)\n", err)
		os.Exit(1)
	}
	m := dash.New(gh.New(gh.ExecRunner{}, name), name, *decisions, *sessions) // coverage-ignore: main has no test; dash tests drive both paths through New
	m.CapacityScript = *capacity
	if snapshot {
		fmt.Print(m.Snapshot())
		return
	}
	m.Remind = *remind
	p := tea.NewProgram(m, tea.WithAltScreen())
	stopTrain := func() {}
	if *script != "" {
		m.RunsTrain = true
		stopTrain = runTrain(*script, name, p)
	}
	_, err = p.Run()
	stopTrain()
	fmt.Print("\x1b[?7h") // the view turns line wrap off; give the terminal it back
	if err != nil {
		fmt.Fprintln(os.Stderr, "tingfinn:", err)
		os.Exit(1)
	}
}

// runTrain starts the merge train under supervision, its notes going to p's
// status line; the func it returns stops the train and waits for it.
func runTrain(script, repo string, p *tea.Program) func() {
	dir, _ := os.Getwd()
	state := nilsson.TrainDir(repo)
	if err := os.MkdirAll(state, 0o755); err != nil {
		fmt.Fprintln(os.Stderr, "tingfinn: merge train:", err)
		return func() {}
	}
	cfg := train.Config{Script: script, Notify: nilsson.LilleGubbenAgent(repo), Dir: dir,
		Log: filepath.Join(state, "train.log"), Retry: 30 * time.Second}
	cx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		train.Supervise(cx, cfg, func(s string) { p.Send(dash.Notice(s)) })
	}()
	return func() { cancel(); wg.Wait() }
}
