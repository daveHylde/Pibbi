package dash

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gitea"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

const giteaRepo = "git.test:3000/o/r"

// onGitea is a board of a Gitea repo whose PR #42 has a failed check, read
// through forge. The board files name the repo as `forge repo view` does, with
// no host.
func onGitea(t *testing.T) (*org, *fakeRunner) {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	o := newOrg(t)
	f := &fakeRunner{empty: true, canned: map[string]string{
		"pr list --state open":                    `[{"number":42,"title":"Add feature","headRefName":"feat/7-x","mergeStateStatus":"BLOCKED","statusCheckRollup":[{"__typename":"CheckRun","status":"COMPLETED","conclusion":"FAILURE"}]}]`,
		"pr list --state merged":                  `[]`,
		"pr view 42 --json":                       `{}`,
		"api repos/{owner}/{repo}/issues/42/time": `[]`,
		"pr threads 42":                           `[]`,
		"pr view 3999 --json state --jq .state":   "MERGED\n",
	}}
	c := gitea.New(f, giteaRepo)
	prs, _, err := c.OpenPRs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	o.m.repo, o.m.c, o.m.ov.prs = giteaRepo, c, prs
	o.round.Sessions = []sessions.Session{worker("idle", o.now)}
	return o, f
}

func TestAGiteaPRLeftIdleIsRaised(t *testing.T) {
	o, _ := onGitea(t)
	o.quiet(0, "just idle")
	o.tells(10*time.Minute, `idle spec7-owner in tab "#7 thing": for 10 min with PR #42 open (CI ✗)`)
}

func TestAGiteaRepoReadsTheMergeOrderNoteWhereItsTrainWritesIt(t *testing.T) {
	o, _ := onGitea(t)
	note(t, giteaRepo, 42, "waits for #41")
	o.quiet(0, "just idle")
	o.quiet(10*time.Minute, "waits for its turn in the merge order")
}

func TestADoneGiteaSessionsTabClosesOnceItsPRMerged(t *testing.T) {
	o, f := onGitea(t)
	o.round.Sessions = nil
	o.m.ov.doc.Kids = []nilsson.Kid{{Name: "spec3068-owner", Tab: "spec3068-owner", State: "done", PR: 3999}}
	o.m.ov.tabs[""] = []nilsson.Tab{{ID: "w:t2", Label: "spec3068-owner", Agents: []string{"spec3068-owner"}}}
	o.after(0)
	o.after(3 * time.Minute)
	if !o.h.has("tab close w:t2") {
		t.Fatalf("tab not closed: %v", o.h.calls)
	}
	if f.called("pr view 3999 --json state --jq .state -R "+giteaRepo) != 1 {
		t.Errorf("calls: %q", f.calls)
	}
}

// The merge train's folder is named by `forge repo key`: tingfinn must use it too.
func TestTheTrainDirOfAGiteaRepoIsTheOneForgeNames(t *testing.T) {
	forge, err := filepath.Abs("../../../scripts/bin/forge")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	tea := "#!/bin/sh\necho '[{\"name\":\"t\",\"url\":\"http://git.test:3000\"}]'\n"
	if err := os.WriteFile(filepath.Join(dir, "tea"), []byte(tea), 0o755); err != nil {
		t.Fatal(err)
	}
	run := func(name string, args ...string) string {
		cmd := exec.Command(name, args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"))
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("%s %v: %v", name, args, err)
		}
		return strings.TrimSpace(string(out))
	}
	run("git", "init", "-q")
	run("git", "remote", "add", "origin", "http://git.test:3000/o/r.git")
	name := run(forge, "repo", "gitea")
	key := run(forge, "repo", "key", name)
	if got := filepath.Base(nilsson.TrainDir(name)); name != giteaRepo || got != key {
		t.Errorf("repo %q: tingfinn's %q, forge's %q", name, got, key)
	}
}

// Recorded from Gitea 28.5 through `forge api …/actions/runs`, one run per state: what has not started or ended is 1970.
const giteaRuns = `{"total_count":4,"workflow_runs":[
{"id":10,"name":"Waits","head_branch":"main","status":"queued","conclusion":"","created_at":"2026-12-24T07:20:36Z","run_started_at":"1970-01-01T00:00:00Z","updated_at":"1970-01-01T00:00:00Z","pull_requests":[]},
{"id":6,"name":"Sleeps","head_branch":"main","status":"in_progress","conclusion":"","created_at":"2026-12-24T07:20:36Z","run_started_at":"2026-12-24T07:20:37Z","updated_at":"1970-01-01T00:00:00Z","pull_requests":[]},
{"id":5,"name":"Passes","head_branch":"main","status":"completed","conclusion":"success","created_at":"2026-12-24T07:20:36Z","run_started_at":"2026-12-24T07:20:37Z","updated_at":"2026-12-24T07:20:37Z","pull_requests":[]},
{"id":4,"name":"Fails","head_branch":"main","status":"completed","conclusion":"failure","created_at":"2026-12-24T07:20:36Z","run_started_at":"2026-12-24T07:20:37Z","updated_at":"2026-12-24T07:20:37Z","pull_requests":[]}]}`

func TestTheActionsCardOnScreenShowsAGiteaReposRuns(t *testing.T) {
	m, _, _ := overviewTest(t)
	f := &fakeRunner{empty: true, canned: map[string]string{"api repos/{owner}/{repo}/actions/runs?per_page=50 -R " + giteaRepo: giteaRuns}}
	m.repo, m.c = giteaRepo, gitea.New(f, giteaRepo)
	now := time.Date(2026, 12, 24, 7, 30, 0, 0, time.UTC)
	m.now = func() time.Time { return now }
	drive(t, m, m.ovLoad(false, true))
	at := func(s int) string { return time.Date(2026, 12, 24, 7, 20, s, 0, time.UTC).Local().Format("15:04") }
	screen := screenText(m)
	for _, want := range []string{
		"ACTIONS  ✘1 ◌1 ●1",
		"✘ 0s " + at(37) + " run on main failed: Fai…",
		"◌ 9m " + at(36) + " queued Waits main",
		"● 9m " + at(37) + " Sleeps main",
	} {
		if !strings.Contains(screen, want) {
			t.Errorf("screen lacks %q:\n%s", want, screen)
		}
	}
}

// `close --repo` gets GitHub's name with its host as it was typed.
func TestForgeNameGoesByTheHost(t *testing.T) {
	for repo, want := range map[string]string{"github.com/o/r": "GitHub", "https://github.com/o/r": "GitHub", "o/r": "GitHub", giteaRepo: "Gitea"} {
		if got := forgeName(repo); got != want {
			t.Errorf("%s: %s", repo, got)
		}
	}
}
