package dash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// closeHerdr is the repo workspace of this machine (tab w:<label> for each of
// tabs, with one pane p:<label> running an idle agent) and of the machine
// "Remote" (r:<label> for each of remote). status and screen are by label.
type closeHerdr struct {
	tabs, remote   []string
	status, screen map[string]string
	fail           string // a call prefix that fails
	noPanes        bool
	calls          []string
}

func (h *closeHerdr) run(_ context.Context, args ...string) ([]byte, error) {
	j := strings.Join(args, " ")
	h.calls = append(h.calls, j)
	if h.fail != "" && strings.HasPrefix(j, h.fail) {
		return nil, errors.New("no herdr server")
	}
	tabs, ws := h.tabs, "w"
	if rest, ok := strings.CutPrefix(j, "--machine Remote "); ok {
		j, tabs, ws = rest, h.remote, "r"
	}
	switch {
	case j == "machine list --json":
		return []byte(`[{"label":"Remote","enabled":true}]`), nil
	case j == "agent list":
		return []byte(fmt.Sprintf(`{"result":{"agents":[{"name":"herr-nilsson-r","tab_id":"%s:herr-nilsson-r","workspace_id":"%s"}]}}`, ws, ws)), nil
	case strings.HasPrefix(j, "tab list"):
		var out []string
		for i, l := range tabs {
			out = append(out, fmt.Sprintf(`{"tab_id":"%s:%s","label":"[%d] %s","agent_status":"idle"}`, ws, l, i+1, l))
		}
		return []byte(`{"result":{"tabs":[` + strings.Join(out, ",") + `]}}`), nil
	case j == "pane list" && !h.noPanes:
		var out []string
		for _, l := range tabs {
			status := h.status[l]
			if status == "" {
				status = "idle"
			}
			out = append(out, fmt.Sprintf(`{"pane_id":"p:%s","tab_id":"%s:%s","agent":"pi","agent_status":"%s"}`, l, ws, l, status))
		}
		return []byte(`{"result":{"panes":[` + strings.Join(out, ",") + `]}}`), nil
	case strings.HasPrefix(j, "pane read p:"):
		return []byte(h.screen[strings.TrimPrefix(args[2], "p:")]), nil
	}
	return []byte(`{}`), nil
}

func (h *closeHerdr) closed() []string {
	var out []string
	for _, c := range h.calls {
		if strings.Contains(c, "tab close") {
			out = append(out, c)
		}
	}
	return out
}

// closeGH is gh where #5 is as item says and the open PRs are prs.
type closeGH struct {
	item, prs     string
	down, prsDown bool
}

func (g closeGH) Run(_ context.Context, args ...string) ([]byte, error) {
	switch {
	case g.down:
		return nil, errors.New("offline")
	case strings.Contains(strings.Join(args, " "), "issueOrPullRequest"):
		return []byte(`{"data":{"repository":{"issueOrPullRequest":` + g.item + `}}}`), nil
	case g.prsDown:
		return nil, errors.New("offline")
	}
	return []byte(`{"data":{"repository":{"pullRequests":{"nodes":[` + g.prs + `]}}}}`), nil
}

const (
	issueClosed = `{"issueState":"CLOSED"}`
	issueOpen   = `{"issueState":"OPEN"}`
)

// closeTest is a board whose session kid-a, in tab kid-a, is on #5 with PR #12.
type closeTest struct {
	board
	h *closeHerdr
	g closeGH
}

func newCloseTest(t *testing.T) *closeTest {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	c := &closeTest{board: newBoard(t, cmdHerdr{}), h: &closeHerdr{tabs: []string{"herr-nilsson-r", "kid-a", "other"}}, g: closeGH{item: issueClosed}}
	c.files(`{"version":1}`, `{"name":"kid-a","issue":5,"pr":12,"tab":"kid-a","state":"working"}`)
	c.c.Herdr = nilsson.Herdr{Run: c.h.run}
	return c
}

func (c *closeTest) files(decisions, kids string) {
	c.t.Helper()
	boardFiles(c.t, filepath.Dir(c.path), decisions, `{"version":1,"kids":[`+kids+`]}`)
}

func (c *closeTest) close(args ...string) error {
	c.c.GitHub = func(repo string) *gh.Client { return gh.New(c.g, repo) }
	if len(args) == 0 {
		args = []string{"--issue", "5"}
	}
	return c.run(append([]string{"close"}, args...)...)
}

func (c *closeTest) closes(args ...string) {
	c.t.Helper()
	if err := c.close(args...); err != nil {
		c.t.Fatalf("close %q: %v", args, err)
	}
	if got, want := c.h.closed(), []string{"tab close w:kid-a"}; !slices.Equal(got, want) {
		c.t.Fatalf("closed %q, want %q", got, want)
	}
}

func (c *closeTest) keeps(why string, args ...string) {
	c.t.Helper()
	if err := c.close(args...); err == nil || !strings.Contains(err.Error(), why) {
		c.t.Fatalf("close %q: err = %v, want %q", args, err, why)
	}
	if got := c.h.closed(); got != nil {
		c.t.Fatalf("refused, yet closed %q", got)
	}
}

// publish writes the state a session in pane publishes, as this test process,
// written age ago; started "" is this process's own start time.
func publish(t *testing.T, pane, started, reasons string, age time.Duration) {
	t.Helper()
	if started == "" {
		started = startedAt(os.Getpid())
	}
	dir := filepath.Join(stateDir(), "sessions")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	why := []string{}
	if reasons != "" {
		why = []string{reasons}
	}
	b, _ := json.Marshal(map[string]any{"pid": os.Getpid(), "started": started, "pane": pane, "safe": reasons == "", "reasons": why})
	path := filepath.Join(dir, fmt.Sprintf("%d.json", os.Getpid()))
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-age)
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

func TestCloseClosesTheTabOfAFinishedRow(t *testing.T) {
	t.Run("safe by its published state, whatever herdr says it does", func(t *testing.T) {
		c := newCloseTest(t)
		c.h.status = map[string]string{"kid-a": "working"}
		publish(t, "p:kid-a", "", "", 0)
		c.closes()
	})
	t.Run("without one, herdr says it neither works nor asks", func(t *testing.T) {
		newCloseTest(t).closes()
	})
	t.Run("by a PR closed without merging", func(t *testing.T) {
		c := newCloseTest(t)
		c.g.item = `{"prState":"CLOSED"}`
		c.closes("--pr", "12")
	})
	t.Run("by its merged PR, the issue still open", func(t *testing.T) {
		c := newCloseTest(t)
		c.g.item = `{"issueState":"OPEN","closedByPullRequestsReferences":{"nodes":[{"state":"MERGED"}]}}`
		c.closes()
	})
	t.Run("a tab with no session, by its label", func(t *testing.T) {
		c := newCloseTest(t)
		c.files(`{"version":1}`, "")
		c.h.tabs = []string{"herr-nilsson-r", "#5 fix", "#50 other"}
		if err := c.close(); err != nil {
			t.Fatal(err)
		}
		if got := c.h.closed(); !slices.Equal(got, []string{"tab close w:#5 fix"}) {
			t.Fatalf("closed %q", got)
		}
	})
	t.Run("a crashed session's state, no agent left in the pane, is no state", func(t *testing.T) {
		c := newCloseTest(t)
		publish(t, "p:elsewhere", "1", "", 0)
		c.closes()
	})
}

func TestCloseRefuses(t *testing.T) {
	kid := `{"name":"kid-a","issue":5,"tab":"kid-a","state":"working"}`
	for name, tc := range map[string]struct {
		why  string
		with func(c *closeTest)
	}{
		"an open issue":            {"#5 is unfinished", func(c *closeTest) { c.g.item = issueOpen }},
		"a PR of it still open":    {"PR #12 is still open", func(c *closeTest) { c.g.prs = `{"number":12,"title":"t","headRefName":"agent/5-x"}` }},
		"an open PR on its branch": {"PR #13 is still open", func(c *closeTest) { c.g.prs = `{"number":13,"title":"t","headRefName":"agent/5-y"}` }},
		"GitHub down":              {"GitHub could not be read", func(c *closeTest) { c.g.down = true }},
		"the user's own tab":       {"the user's own", func(c *closeTest) { c.files(`{"version":1,"yours":["KID-A"]}`, kid) }},
		"herr-nilsson's tab":       {"herr-nilsson's own tab", func(c *closeTest) { c.files(`{"version":1}`, `{"name":"herr-nilsson-r","issue":5}`) }},
		"a tab on another machine": {"on Remote", func(c *closeTest) {
			c.h.tabs, c.h.remote = nil, []string{"kid-a"}
			c.files(`{"version":1}`, `{"name":"kid-a","issue":5,"tab":"kid-a","machine":"Remote"}`)
		}},
		"the open PRs unreadable":   {"GitHub could not be read", func(c *closeTest) { c.g.prsDown = true }},
		"a tab with no pane listed": {"no pane", func(c *closeTest) { c.h.noPanes = true }},
		"the published states unreadable": {"cannot be read", func(c *closeTest) {
			if err := os.MkdirAll(stateDir(), 0o755); err != nil {
				c.t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(stateDir(), "sessions"), nil, 0o644); err != nil {
				c.t.Fatal(err)
			}
		}},
		"an open PR its title names": {"PR #12 is still open", func(c *closeTest) {
			c.files(`{"version":1}`, `{"name":"kid-a","tab":"kid-a","pr":12}`)
			c.g.prs = `{"number":12,"title":"Fix #5","headRefName":"x"}`
		}},
		"no tab":                      {"#5 has no tab", func(c *closeTest) { c.h.tabs = []string{"herr-nilsson-r", "other"} }},
		"several tabs, listed":        {"several tabs, none closed: [2] kid-a, [3] #5 wizard", func(c *closeTest) { c.h.tabs = []string{"herr-nilsson-r", "kid-a", "#5 wizard"} }},
		"herdr's tabs unreadable":     {"herdr could not be read", func(c *closeTest) { c.h.fail = "tab list" }},
		"the machine list unreadable": {"herdr could not be read", func(c *closeTest) { c.h.fail = "machine list" }},
		"another machine unreadable":  {"herdr could not be read", func(c *closeTest) { c.h.fail = "--machine Remote" }},
		"the panes unreadable":        {"herdr could not be read", func(c *closeTest) { c.h.fail = "pane list" }},
		"a screen unreadable":         {"could not tell", func(c *closeTest) { c.h.fail = "pane read" }},
		"an agent at work":            {"works", func(c *closeTest) { c.h.status = map[string]string{"kid-a": "working"} }},
		"a blocked agent":             {"asks", func(c *closeTest) { c.h.status = map[string]string{"kid-a": "blocked"} }},
		"an open dialog":              {"asks", func(c *closeTest) { c.h.screen = map[string]string{"kid-a": openDialog} }},
		"an agent of unknown status":  {"does not know", func(c *closeTest) { c.h.status = map[string]string{"kid-a": "unknown"} }},
		"a session that is not safe":  {"subagents are running", func(c *closeTest) { publish(c.t, "p:kid-a", "", "subagents are running", 0) }},
		"a blocked agent with safe state": {"asks", func(c *closeTest) {
			c.h.status = map[string]string{"kid-a": "blocked"}
			publish(c.t, "p:kid-a", "", "", 0)
		}},
		"a stale state":                 {"stale", func(c *closeTest) { publish(c.t, "p:kid-a", "", "", time.Hour) }},
		"a state whose process is gone": {"stale", func(c *closeTest) { publish(c.t, "p:kid-a", "1", "", 0) }},
		"a state that cannot be read": {"cannot be read", func(c *closeTest) {
			publish(c.t, "p:kid-a", "", "", 0)
			path := filepath.Join(stateDir(), "sessions", fmt.Sprintf("%d.json", os.Getpid()))
			if err := os.WriteFile(path, []byte("{"), 0o644); err != nil {
				c.t.Fatal(err)
			}
		}},
		"no decisions file":   {"no such file", func(c *closeTest) { os.Remove(c.path) }},
		"a broken board file": {"sessions", func(c *closeTest) { c.files(`{"version":1}`, `{`) }},
	} {
		t.Run(name, func(t *testing.T) {
			c := newCloseTest(t)
			tc.with(c)
			c.t = t
			c.keeps(tc.why)
		})
	}
	t.Run("no number, or two", func(t *testing.T) {
		c := newCloseTest(t)
		c.keeps("--issue or --pr", "--repo", "o/r")
		c.keeps("--issue or --pr", "--issue", "5", "--pr", "12")
	})
}

func TestAWaitingItemNamesItsTabByHerdrID(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.ok("waiting", "add", "--tab", "w:ask", "--action", "Answer")
	boardFiles(t, filepath.Dir(b.path), "", `{"version":1,"kids":[{"name":"kid-a","issue":5,"tab":"ask","state":"working"}]}`)
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	m := New(gh.New(newWaitsGH(), "o/r"), "o/r", b.path, filepath.Join(filepath.Dir(b.path), "o_r.sessions.json"))
	m.herdr = b.c.Herdr
	got := strings.Join(sectionOf(m.Snapshot(), "Waiting on you"), "\n")
	if !strings.Contains(got, "tab [3] ask · task #5") || strings.Contains(got, "NOT READY") {
		t.Fatalf("the tab named by id:\n%s", got)
	}
}

// sectionOf is a snapshot's lines under heading name.
func sectionOf(snapshot, name string) []string {
	_, rest, _ := strings.Cut(snapshot, "## "+name)
	rest, _, _ = strings.Cut(rest, "\n## ")
	return strings.Split(rest, "\n")
}

func TestCloseFindsARowByItsSessionsBranch(t *testing.T) {
	c := newCloseTest(t)
	c.files(`{"version":1}`, `{"name":"kid-a","tab":"kid-a","branch":"agent/5-x"}`)
	c.closes()
}

func TestCloseSkipsStateFilesOfNoRunningSession(t *testing.T) {
	c := newCloseTest(t)
	dir := filepath.Join(stateDir(), "sessions")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"notes.txt", "999999999.json"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("{"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	c.closes()
}

func TestCloseRefusesBadArguments(t *testing.T) {
	c := newCloseTest(t)
	c.c.Repo = func(context.Context) (string, error) { return "", errors.New("no repo") }
	for why, args := range map[string][]string{
		"flag provided":     {"close", "--nope", "--decisions", c.path},
		"unexpected":        {"close", "now", "--decisions", c.path},
		"needs --decisions": {"close", "--issue", "5"},
		"cannot resolve":    {"close", "--issue", "5", "--decisions", c.path},
	} {
		if _, err := c.c.Run(context.Background(), args); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("%q: err = %v, want %q", args, err, why)
		}
	}
	if got := c.h.closed(); got != nil {
		t.Fatalf("refused, yet closed %q", got)
	}
}
