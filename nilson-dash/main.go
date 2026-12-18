// Command nilson-dash is hr-nilson's dashboard: one repo's agent sessions,
// open PRs, merge train and what waits on you, live in one terminal screen.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/nilson-dash/internal/dash"
	"github.com/daveHylde/Pibbi/nilson-dash/internal/gh"
)

func main() {
	repo := flag.String("repo", "", "repository as owner/name (default: the current directory's)")
	path := flag.String("nilson", "", "hr-nilson's JSON (schema: README.md)")
	flag.Parse()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	name, err := gh.New(gh.ExecRunner{}, *repo).ResolveRepo(ctx)
	cancel()
	if err == nil && name == "" {
		err = fmt.Errorf("empty repository name")
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "nilson-dash: cannot resolve repository: %v\n(run inside a GitHub repo or pass --repo owner/name)\n", err)
		os.Exit(1)
	}
	m := dash.New(gh.New(gh.ExecRunner{}, name), name, *path)
	_, err = tea.NewProgram(m, tea.WithAltScreen()).Run()
	fmt.Print("\x1b[?7h") // the view turns line wrap off; give the terminal it back
	if err != nil {
		fmt.Fprintln(os.Stderr, "nilson-dash:", err)
		os.Exit(1)
	}
}
