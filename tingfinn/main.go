// Command tingfinn is a repo's work board: its agent sessions and subagents,
// open PRs and who owns them, merge train and what waits on you, live in one
// terminal screen; `tingfinn snapshot` prints it once, and the board commands
// (`tingfinn waiting add`, …) change herr-nilsson's decisions file.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/dash"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gitea"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/train"
)

func main() {
	args := os.Args[1:]
	if len(args) > 0 && dash.IsCommand(args[0]) { // coverage-ignore: main has no test; dash's commands_test.go runs the commands
		runCommand(args) // coverage-ignore: main has no test
		return           // coverage-ignore: main has no test
	} // coverage-ignore: main has no test
	snapshot := len(args) > 0 && args[0] == "snapshot"
	if snapshot {
		args = args[1:]
	}
	fs := flag.NewFlagSet("tingfinn", flag.ExitOnError)
	fs.Usage = func() {
		fmt.Fprintln(fs.Output(), "usage: tingfinn [snapshot] [flags]\n       "+dash.CommandUsage+"\n\nsnapshot prints the board once as Markdown and exits.") // coverage-ignore: main has no test
		fs.PrintDefaults()
	}
	repo := fs.String("repo", "", "repository as owner/name (default: the current directory's)")
	decisions := fs.String("decisions", "", "herr-nilsson's decisions file (schema: README.md)")                                                                                                            // coverage-ignore: main has no test; dash tests drive both paths through New
	sessions := fs.String("sessions", "", "the dispatcher's sessions file (schema: README.md)")                                                                                                             // coverage-ignore: main has no test; dash tests drive both paths through New
	script := fs.String("train", "", "merge-train.sh to run as this board's child, reporting each PR to its owning session, else herr-nilsson (run from the repo's checkout)")                              // coverage-ignore: main has no test
	dispatch := fs.String("dispatch", "", "herr-nilsson's dispatch.sh to run as this board's child, starting the calculated order's work (needs --decisions and --sessions; run from the repo's checkout)") // coverage-ignore: main has no test
	slots := fs.String("slots", defaultSlots(), "Pibbi's scripts/slots.ts: show the slots and the work order; \"\" for none")                                                                               // coverage-ignore: main has no test
	project := fs.Int("project", 0, "the GitHub project number of the priority board (default: the repo's lowest-numbered open linked project)")                                                            // coverage-ignore: main has no test
	remind := fs.Duration("remind", dash.DefaultRemind, "remind the user about the top waiting item this often, a red one every 15m at most; 0 = no reminders")                                             // coverage-ignore: main has no test
	_ = fs.Parse(args)

	name := boardRepo(*repo)
	var err error
	c := client(name)                // coverage-ignore: main has no test
	if g, ok := c.(*gh.Client); ok { // coverage-ignore: main has no test
		g.Project = *project // coverage-ignore: main has no test
	} // coverage-ignore: main has no test
	m := dash.New(c, name, *decisions, *sessions)       // coverage-ignore: main has no test; dash tests drive both paths through New
	m.SlotsScript, m.TmpDir = *slots, dash.MachineTmp() // coverage-ignore: main has no test
	if snapshot {
		fmt.Print(m.Snapshot())
		return
	}
	m.Remind = *remind
	// not for a snapshot, which only prints // coverage-ignore: main has no test
	if exe, err := os.Executable(); err == nil { // coverage-ignore: main has no test; tmpclean_board_test.go runs both
		m.CleanTmp = dash.StartTmpClean(exe) // coverage-ignore: main has no test
	} // coverage-ignore: main has no test
	p := tea.NewProgram(m, tea.WithAltScreen())
	stopTrain, stopDispatch := func() {}, func() {} // coverage-ignore: main has no test
	var rounds []*train.Stop                        // coverage-ignore: main has no test
	if *script != "" {
		m.RunsTrain = true
		m.ReadyGate = filepath.Join(filepath.Dir(*script), "ready-gate.sh") // coverage-ignore: main has no test; dash tests set ReadyGate
		rounds = append(rounds, train.NewStop("merge train"))               // coverage-ignore: main has no test
		stopTrain = runTrain(*script, name, p, rounds[len(rounds)-1])       // coverage-ignore: main has no test
	}
	if *dispatch != "" { // coverage-ignore: main has no test; the supervision is train.Supervise's, tested there
		if *decisions == "" || *sessions == "" { // coverage-ignore: main has no test
			fmt.Fprintln(os.Stderr, "tingfinn: --dispatch needs --decisions and --sessions") // coverage-ignore: main has no test
			os.Exit(2)                                                                       // coverage-ignore: main has no test
		} // coverage-ignore: main has no test
		rounds = append(rounds, train.NewStop("dispatcher"))                                                                 // coverage-ignore: main has no test
		stopDispatch = runDispatch(*dispatch, name, dispatchArgs(*decisions, *sessions, *project), p, rounds[len(rounds)-1]) // coverage-ignore: main has no test
		m.Watch = true                                                                                                       // coverage-ignore: main has no test; watch_test.go drives the watch
		m.WatchTemp()                                                                                                        // coverage-ignore: main has no test; runaway_test.go drives it
	}
	m.StopRounds = func(cx context.Context) error { return train.Rounds(cx, rounds...) } // coverage-ignore: main has no test; train.Rounds is tested
	m.ResumeRounds = func() {                                                            // coverage-ignore: main has no test
		for _, r := range rounds { // coverage-ignore: main has no test
			r.Cancel() // coverage-ignore: main has no test
		} // coverage-ignore: main has no test
	} // coverage-ignore: main has no test
	_, err = p.Run()
	stopDispatch() // coverage-ignore: main has no test
	stopTrain()
	fmt.Print("\x1b[?7h") // the view turns line wrap off; give the terminal it back
	if err != nil {
		fmt.Fprintln(os.Stderr, "tingfinn:", err)
		os.Exit(1)
	}
}

var exit = os.Exit

// boardRepo is the repo the board is of; without one it says why and exits.
func boardRepo(given string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	name, err := resolveRepo(ctx, given)
	if err == nil && name == "" {
		err = fmt.Errorf("empty repository name")
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "tingfinn: cannot resolve repository: %v\n(run inside a GitHub or Gitea repo, or pass --repo owner/name or host/owner/name)\n", err)
		exit(1)
	}
	return name
}

// defaultSlots is scripts/slots.ts of the Pibbi this binary was built from (build.sh).
func defaultSlots() string {
	_, src, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(src), "../scripts/slots.ts")
}

// runCommand runs one board command, exiting 1 with the reason when it refuses.
func runCommand(args []string) { // coverage-ignore: main has no test; dash's commands_test.go runs the commands
	cx, cancel := context.WithTimeout(context.Background(), time.Minute)            // coverage-ignore: main has no test
	defer cancel()                                                                  // coverage-ignore: main has no test
	c := dash.Commands{Herdr: nilsson.Herdr{Run: nilsson.ExecHerdr}, Now: time.Now, // coverage-ignore: main has no test
		GitHub: client,                                                                  // coverage-ignore: main has no test
		Repo:   func(cx context.Context) (string, error) { return resolveRepo(cx, "") }} // coverage-ignore: main has no test
	// the only place tmp-clean is told the machine's directories
	c.TmpRoot = "/tmp"                // coverage-ignore: main has no test
	c.CacheDir, _ = os.UserCacheDir() // coverage-ignore: main has no test
	out, err := c.Run(cx, args)       // coverage-ignore: main has no test
	if err != nil {                   // coverage-ignore: main has no test
		if out != "" { // coverage-ignore: main has no test
			fmt.Println(out) // coverage-ignore: main has no test
		} // coverage-ignore: main has no test
		fmt.Fprintln(os.Stderr, "tingfinn:", err) // coverage-ignore: main has no test
		os.Exit(1)                                // coverage-ignore: main has no test
	} // coverage-ignore: main has no test
	fmt.Println(out) // coverage-ignore: main has no test
}

// forgeRunner runs the forge of the Pibbi this binary was built from.
func forgeRunner() gitea.ForgeRunner {
	return gitea.ForgeRunner{Path: filepath.Join(filepath.Dir(defaultSlots()), "bin", "forge")}
}

// resolveRepo is the repo that given names, or the current directory's: a Gitea
// one with its host, else as gh names it.
func resolveRepo(cx context.Context, given string) (string, error) {
	name, ferr := gitea.Resolve(cx, forgeRunner(), given)
	if name != "" {
		return name, nil
	}
	name, err := gh.New(gh.ExecRunner{}, given).ResolveRepo(cx)
	if err != nil {
		err = errors.Join(err, ferr)
	}
	return name, err
}

// client reads and writes repo: through forge when its name has another host
// than GitHub.
func client(repo string) dash.GitHub {
	if gh.Elsewhere(repo) {
		return gitea.New(forgeRunner(), repo)
	}
	return gh.New(gh.ExecRunner{}, gh.Short(repo))
}

// runTrain starts the merge train under supervision, its notes going to p's
// status line; the func it returns stops the train and waits for it.
func runTrain(script, repo string, p *tea.Program, stop *train.Stop) func() { // coverage-ignore: main has no test; train.Supervise is tested
	dir, _ := os.Getwd()
	state := nilsson.TrainDir(repo)
	cfg := train.Config{Script: script, Notify: nilsson.NilssonAgent(repo), Dir: dir, // coverage-ignore: main has no test; the train resolves each PR's owner, herr-nilsson the fallback
		Log: filepath.Join(state, "train.log"), Retry: 30 * time.Second, Stop: stop, // coverage-ignore: main has no test
		Down: func(d train.Down) { p.Send(dash.TrainDown(d)) }} // coverage-ignore: main has no test
	return supervise(cfg, p) // coverage-ignore: main has no test
}

// runDispatch starts the dispatcher under the same supervision as the train,
// reporting to herr-nilsson; the func it returns stops it and waits for it.
func runDispatch(script, repo string, args []string, p *tea.Program, stop *train.Stop) func() { // coverage-ignore: main has no test
	dir, _ := os.Getwd()                                                                                  // coverage-ignore: main has no test
	return supervise(train.Config{Name: "dispatcher", Script: script, Notify: nilsson.NilssonAgent(repo), // coverage-ignore: main has no test
		Args: args, Dir: dir, // coverage-ignore: main has no test
		Log: nilsson.DispatchLog(repo), Retry: 30 * time.Second, Stop: stop}, p) // coverage-ignore: main has no test
}

// dispatchArgs are dispatch.sh's arguments: the board files, and the --project
// this board was given, so both use the same project board.
func dispatchArgs(decisions, sessions string, project int) []string {
	args := []string{"--decisions", decisions, "--sessions", sessions}
	if project != 0 {
		args = append(args, "--project", strconv.Itoa(project))
	}
	return args
}

// supervise runs cfg's script until the func it returns is called, its notes
// going to p's status line; that func stops it and waits for it.
func supervise(cfg train.Config, p *tea.Program) func() { // coverage-ignore: main has no test; train.Supervise is tested
	cx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		train.Supervise(cx, cfg, func(s string) { p.Send(dash.Notice(s)) })
	}()
	return func() { cancel(); wg.Wait() }
}
