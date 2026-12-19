// Command nilsson-dash is herr-nilsson's dashboard: one repo's agent sessions,
// open PRs, merge train and what waits on you, live in one terminal screen.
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

	"github.com/daveHylde/Pibbi/nilsson-dash/internal/dash"
	"github.com/daveHylde/Pibbi/nilsson-dash/internal/gh"
	"github.com/daveHylde/Pibbi/nilsson-dash/internal/nilsson"
	"github.com/daveHylde/Pibbi/nilsson-dash/internal/train"
)

func main() {
	repo := flag.String("repo", "", "repository as owner/name (default: the current directory's)")
	path := flag.String("nilsson", "", "herr-nilsson's JSON (schema: README.md)")
	oldPath := flag.String("nilson", "", "old name of --nilsson, accepted for one release")
	script := flag.String("train", "", "merge-train.sh to run as this dashboard's child, reporting to herr-nilsson (run from the repo's checkout)")
	flag.Parse()
	if *path == "" {
		*path = *oldPath
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	name, err := gh.New(gh.ExecRunner{}, *repo).ResolveRepo(ctx)
	cancel()
	if err == nil && name == "" {
		err = fmt.Errorf("empty repository name")
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "nilsson-dash: cannot resolve repository: %v\n(run inside a GitHub repo or pass --repo owner/name)\n", err)
		os.Exit(1)
	}
	m := dash.New(gh.New(gh.ExecRunner{}, name), name, *path)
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
		fmt.Fprintln(os.Stderr, "nilsson-dash:", err)
		os.Exit(1)
	}
}

// runTrain starts the merge train under supervision, its notes going to p's
// status line; the func it returns stops the train and waits for it.
func runTrain(script, repo string, p *tea.Program) func() {
	dir, _ := os.Getwd()
	state := nilsson.TrainDir(repo)
	if err := os.MkdirAll(state, 0o755); err != nil {
		fmt.Fprintln(os.Stderr, "nilsson-dash: merge train:", err)
		return func() {}
	}
	cfg := train.Config{Script: script, Notify: nilsson.NilssonAgent(repo), Dir: dir,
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
