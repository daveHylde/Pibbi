package dash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

type fakeHerdr struct {
	mu    sync.Mutex
	calls []string
	fail  string // a call prefix that fails
}

func (f *fakeHerdr) run(_ context.Context, args ...string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	j := strings.Join(args, " ")
	f.calls = append(f.calls, j)
	switch {
	case f.fail != "" && strings.HasPrefix(j, f.fail):
		return nil, errors.New("herdr failed")
	case j == "machine list --json":
		return []byte(`[]`), nil
	case j == "agent list":
		return []byte(`{"result":{"agents":[{"name":"herr-nilsson-r","tab_id":"w:t1","workspace_id":"w"},` +
			`{"name":"kid-a","tab_id":"w:t2","workspace_id":"w"}]}}`), nil
	case j == "tab list --workspace w":
		return []byte(`{"result":{"tabs":[{"tab_id":"w:t1","label":"[1] herr-nilsson-r","agent_status":"idle"},` +
			`{"tab_id":"w:t2","label":"[2] kid-a","agent_status":"working"}]}}`), nil
	}
	return []byte(`{}`), nil
}

func (f *fakeHerdr) has(prefix string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			return true
		}
	}
	return false
}

const (
	openPRsJSON = `{"data":{"repository":{"pullRequests":{"nodes":[` +
		`{"number":42,"title":"Add feature","author":{"login":"erin"},"mergeStateStatus":"BEHIND","autoMergeRequest":{"enabledAt":"2026-12-19T20:00:00Z"},"reviewDecision":"APPROVED","commits":{"nodes":[]},"reviewThreads":{"nodes":[]}},` +
		`{"number":43,"title":"Fix bug","author":{"login":"bob"},"mergeStateStatus":"BLOCKED","commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"FAILURE"}}}]},"reviewThreads":{"nodes":[{"isResolved":false}]}},` +
		`{"number":44,"title":"Orphan","author":{"login":"carl"},"mergeStateStatus":"CLEAN","commits":{"nodes":[]},"reviewThreads":{"nodes":[]}}]}}}}`
	// The priority board: project 3, linked to o/r.
	projectsJSON = `{"data":{"repository":{"projectsV2":{"nodes":[{"number":3,"closed":false}]}}}}`
	boardJSON    = `{"data":{"repository":{"projectV2":{"items":{"pageInfo":{"hasNextPage":false},"nodes":[` +
		`{"content":{"number":5,"title":"Overview tab","state":"OPEN","repository":{"nameWithOwner":"o/r"},"subIssuesSummary":{"total":3,"completed":1},` +
		`"subIssues":{"nodes":[{"number":6,"title":"Cards","state":"CLOSED"},{"number":7,"title":"Keys","state":"OPEN"}]},"issueFieldValues":{"nodes":[{"name":"High","field":{"name":"Priority"}}]}}},` +
		`{"content":{"number":8,"title":"Docs pass","state":"OPEN","repository":{"nameWithOwner":"o/r"},"issueFieldValues":{"nodes":[{"name":"Medium","field":{"name":"Priority"}}]}}},` +
		`{"content":{"number":10,"title":"Someday","state":"OPEN","repository":{"nameWithOwner":"o/r"}}}]}}}}}`
	// The board's curated layer: herr-nilsson's decisions file and the
	// dispatcher's sessions file, rendered as one board.
	decisionsJSON = `{"version":1,"repo":"o/r","goal":"ship the dashboard","merge_mode":{"mode":"safe-only","set_at":"2026-12-18"},
"waiting":[{"tab":"kid-a","what":"approve the schema","unblocks":"kid-a on #5","since":"2020-01-01T00:00:00Z","mail":"kid-a 2020-01-01 schema question"}],
"upcoming":[{"what":"wizard: stripe keys","waits_for":"kid-a PR #43 merged"}],
"plan":[{"item":"actions","parallel_with":["docs"]}],
"adopted":[{"name":"stray-fix","title":"Hotfix login","state":"working"}]}`
	sessionsJSON = `{"version":1,"repo":"o/r",
"kids":[{"name":"kid-a","issue":5,"title":"Overview tab","state":"working","pr":43,"asks":"build it","next":"write tests","tab":"kid-a","inbox":"kid-a"},
 {"name":"grill-search","role":"spec","title":"Search","state":"grilling"}]}`
)

// boardFiles writes the decisions and sessions files into dir; "" leaves one out.
func boardFiles(t *testing.T, dir, decisions, sessions string) (string, string) {
	t.Helper()
	dp, sp := filepath.Join(dir, "o_r.decisions.json"), filepath.Join(dir, "o_r.sessions.json")
	for p, body := range map[string]string{dp: decisions, sp: sessions} {
		if body == "" {
			continue
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dp, sp
}

func overviewTest(t *testing.T) (*Model, *fakeRunner, *fakeHerdr) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("XDG_STATE_HOME", dir)
	t.Setenv("CAPACITY_SESSIONS_MAX", "")
	t.Setenv("PI_CODING_AGENT_DIR", dir) // no role-state.json: the developer's board
	dp, sp := boardFiles(t, dir, decisionsJSON, sessionsJSON)
	td := filepath.Join(dir, "merge-train", "o_r")
	if err := os.MkdirAll(td, 0o755); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	ago3 := time.Now().Add(-3*time.Minute - 10*time.Second).UTC().Format(time.RFC3339)
	status := fmt.Sprintf(`{"version":1,"repo":"o/r","updated_at":%q,"running":true,"pid":%d,"queue":[{"pr":42,"title":"Add feature","merge_state":"BEHIND","ci":""}],"next":42,"last_merged":{"pr":40,"at":%q}}`,
		now, os.Getpid(), now)
	if err := os.WriteFile(filepath.Join(td, "status.json"), []byte(status), 0o644); err != nil {
		t.Fatal(err)
	}
	f := &fakeRunner{canned: map[string]string{
		"api graphql -f query=query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pullRequests(first:100,states:[OPEN]": openPRsJSON,
		"issue list --state open --label needs-triage":                                                             `[{"number":9,"title":"Untriaged thing"}]`,
		"api graphql -f query=query($owner:String!,$name:String!){repository(owner:$owner,name:$name){projectsV2(": projectsJSON,
		"api graphql -f query=query($owner:String!,$name:String!,$number:Int!":                                     boardJSON,
		"api repos/o/r/actions/runs": fmt.Sprintf(`{"workflow_runs":[{"id":1,"name":"CI","head_branch":"feat/a","status":"in_progress","created_at":%q,"run_started_at":%q,"updated_at":%q,"pull_requests":[{"number":42}]}]}`,
			ago3, ago3, ago3),
	}}
	h := &fakeHerdr{}
	m := New(gh.New(f, "o/r"), "o/r", dp, sp)
	m.herdr = nilsson.Herdr{Run: h.run}
	m.Update(tea.WindowSizeMsg{Width: 120, Height: 60})
	drive(t, m, m.Init())
	return m, f, h
}

func TestDashSections(t *testing.T) {
	m, _, _ := overviewTest(t)
	s := screenText(m)
	for _, want := range []string{
		"ACTIONS  ●1", "● 3m ", " CI #42",
		"PULL REQUESTS 3  ● train · safe-only", "⇶1  ◐0  ✘1  ⏸0  ✔0 today", "1 #42 Add feature  queued  an update from main", "! #44 Orphan       ready   needs an owner", "  #43 Fix bug      fix     failed CI",
		"▶ Waiting on you · 1", "  approve the schema  [2] kid-a #5",
		"Priority board     progress  session      PR",
		"High · 1", "▶ #5 Overview tab  ●○○ 1/3  ● kid-a [2]  #43 CI ✗  with you: approve the",
		"Medium · 1", "  #8 Docs pass\n",
		"No priority · 1", "  #10 Someday",
		"Off board · 2   PR  tab",
		"Needs triage · herr-nilsson puts these to you", "#9 Untriaged thing",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("overview missing %q:\n%s", want, s)
		}
	}
	// The tabs show no status text and no next step; the train is on the dashboard.
	for _, gone := range []string{"ship the dashboard", "next: the train", "next: kid-a fixes CI", "· idle", "· working", "next: write tests",
		"merge mode:", "Merge train\n", "next to land", "[1] herr-nilsson-r", "Tabs\n", "Open PRs", "Plan ahead",
		"Current activity", "Upcoming", "#7 Keys", "Cards", "MERGE MODE", "WORK", "1 step planned", "set 2026-12-18"} {
		if strings.Contains(s, gone) {
			t.Errorf("overview still shows %q:\n%s", gone, s)
		}
	}
}

func TestPRRowIsOneLine(t *testing.T) {
	b := &ovBuilder{w: 20}
	b.oneLine(ovRow{}, prGlyph(gh.OpenPR{}, false), "#7 a title far too long to fit (erin) · ready")
	if l := b.rows[0].lines; len(l) != 1 || ansi.StringWidth(l[0]) > 20 {
		t.Errorf("PR row = %q, want one line of at most 20 columns", l)
	}
}

func TestGlyphs(t *testing.T) {
	for status, want := range map[string]string{"working": "●", "blocked": "▲", "done": "✔", "idle": "○", "odd": "?", "": ""} {
		if g := agentGlyph(status); g.mark != want {
			t.Errorf("agentGlyph(%q) = %q, want %q", status, g.mark, want)
		}
	}
	for _, c := range []struct {
		p      gh.OpenPR
		queued bool
		want   string
	}{
		{gh.OpenPR{IsDraft: true, ChecksState: "fail"}, false, "◌"},
		{gh.OpenPR{ChecksState: "fail"}, true, "✘"},
		{gh.OpenPR{MergeState: "DIRTY"}, false, "✘"},
		{gh.OpenPR{ReviewDecision: "CHANGES_REQUESTED"}, false, "✎"},
		{gh.OpenPR{OpenThreads: 2}, true, "✎"},
		{gh.OpenPR{MergeState: "BEHIND", ChecksState: "pending"}, true, "⇶"},
		{gh.OpenPR{ChecksState: "pending"}, false, "◐"},
		{gh.OpenPR{MergeState: "BEHIND"}, false, "↓"},
		{gh.OpenPR{}, false, "✔"},
		{gh.OpenPR{Labels: []string{"needs-human"}}, true, "⏸"},
		{gh.OpenPR{Labels: []string{"Needs-Human"}, ChecksState: "fail"}, false, "✘"},
	} {
		if g := prGlyph(c.p, c.queued); g.mark != c.want {
			t.Errorf("prGlyph(%+v, %v) = %q, want %q", c.p, c.queued, g.mark, c.want)
		}
	}
}

// selectRow moves the cursor to the first row containing text.
func selectRow(t *testing.T, m *Model, text string) {
	t.Helper()
	for i, r := range m.rows {
		if r.sel && strings.Contains(strings.Join(r.lines, " "), text) {
			m.cur = i
			return
		}
	}
	t.Fatalf("no selectable row with %q", text)
}

func TestDashActions(t *testing.T) {
	m, f, h := overviewTest(t)

	selectRow(t, m, "[2] kid-a")
	drive(t, m, m.ovEnter())
	if !h.has("tab focus w:t2") {
		t.Errorf("enter did not focus the tab: %v", h.calls)
	}

	// A row with no session tab: Enter does nothing, no browser.
	selectRow(t, m, "#42 Add feature")
	m.setStatus("", false)
	key(t, m, "enter")
	key(t, m, "l")
	if f.called("browse") != 0 || m.status != "" {
		t.Errorf("enter on a row with no tab acted: calls %v, status %q", f.calls, m.status)
	}
}

// The header shows capacity.sh's session cap: CAPACITY_SESSIONS_MAX, else the
// decisions file's capacity.sessions_max (a malformed one ignored), else 10.
func TestDashHeaderShowsSessionCap(t *testing.T) {
	m, _, _ := overviewTest(t)
	header := func() string { return strings.SplitN(screenText(m), "\n", 2)[0] }
	if h := header(); !strings.Contains(h, "tingfinn · o/r · herr-nilsson-r · session cap 10") {
		t.Errorf("header without a cap = %q, want the default 10", h)
	}
	setCap := func(v string) {
		body := strings.Replace(decisionsJSON, `"goal":`, `"capacity":{"sessions_max":`+v+`},"goal":`, 1)
		if err := os.WriteFile(m.ov.decisions, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		m.ovFiles(true)
	}
	setCap("6")
	if h := header(); !strings.Contains(h, "session cap 6") {
		t.Errorf("header = %q, want the file's cap 6", h)
	}
	m2 := New(m.c, "o/r", m.ov.decisions, m.ov.sessions)
	m2.herdr = m.herdr
	if s := m2.Snapshot(); !strings.HasPrefix(s, "# tingfinn · o/r · herr-nilsson-r · session cap 6\n") {
		t.Errorf("snapshot title lacks the cap:\n%s", s)
	}
	t.Setenv("CAPACITY_SESSIONS_MAX", "7")
	if h := header(); !strings.Contains(h, "session cap 7") {
		t.Errorf("header = %q, want the environment's 7", h)
	}
	t.Setenv("CAPACITY_SESSIONS_MAX", "")
	for _, bad := range []string{"0.5", `"5"`, "-2"} {
		setCap(bad)
		if m.ov.docErr != "" {
			t.Errorf("cap %s failed the board: %s", bad, m.ov.docErr)
		}
		if h := header(); !strings.Contains(h, "session cap 10") {
			t.Errorf("cap %s: header = %q, want the default 10", bad, h)
		}
	}
	setCap("4.9")
	if h := header(); !strings.Contains(h, "session cap 4") {
		t.Errorf("header = %q, want 4.9 floored to 4", h)
	}
}

func TestDashWithoutNilsson(t *testing.T) {
	f := &fakeRunner{empty: true}
	h := &fakeHerdr{}
	m := New(gh.New(f, "o/r"), "o/r", "", "")
	m.herdr = nilsson.Herdr{Run: h.run}
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	m.Update(tea.WindowSizeMsg{Width: 100, Height: 40})
	drive(t, m, m.Init())
	s := screenText(m)
	if strings.Contains(s, "Waiting on you") {
		t.Errorf("nilsson section without its file:\n%s", s)
	}
	for _, want := range []string{"Priority board", "board: no open project linked to o/r", "ACTIONS  ✔ quiet", "PULL REQUESTS 0  ○ no train yet"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
}

func TestDashMergeMode(t *testing.T) {
	m, _, h := overviewTest(t)
	key(t, m, "t")
	if _, ok := m.modal.(*pickerModal); !ok {
		t.Fatal("t did not open the merge mode picker")
	}
	if s := screenText(m); !strings.Contains(s, "safe-only (current)") {
		t.Errorf("picker does not mark the current mode:\n%s", s)
	}
	key(t, m, "down")
	key(t, m, "enter")
	if !confirming(m) {
		t.Fatal("merge mode did not ask")
	}
	key(t, m, "y")
	if !h.has("agent prompt herr-nilsson-r user: merge mode none (set in the decisions file)") {
		t.Errorf("merge mode note did not reach herr-nilsson: %v", h.calls)
	}
	d := readJSON(t, m.ov.decisions)
	mm, _ := d["merge_mode"].(map[string]any)
	if mm["mode"] != "none" || mm["set_at"] != time.Now().Format("2006-01-02") {
		t.Errorf("decisions file merge_mode = %v", d["merge_mode"])
	}
	if d["goal"] != "ship the dashboard" || d["version"] != float64(1) {
		t.Errorf("decisions file lost its other fields: %v", d)
	}
	if m.ov.doc.MergeMode.Mode != "none" {
		t.Errorf("board still shows merge mode %q", m.ov.doc.MergeMode.Mode)
	}
}

// t with no decisions file yet writes one holding the mode and the repo.
func TestDashMergeModeNewFile(t *testing.T) {
	m, _, _ := overviewTest(t)
	if err := os.Remove(m.ov.decisions); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	key(t, m, "t")
	key(t, m, "enter")
	key(t, m, "y")
	d := readJSON(t, m.ov.decisions)
	if mm, _ := d["merge_mode"].(map[string]any); mm["mode"] != "all" || d["repo"] != "o/r" || d["version"] != float64(1) {
		t.Errorf("new decisions file = %v", d)
	}
}

// t without --decisions has nowhere to write the mode and says so.
func TestDashMergeModeNoFile(t *testing.T) {
	m, _, h := overviewTest(t)
	m.ov.decisions = ""
	key(t, m, "t")
	key(t, m, "enter")
	key(t, m, "y")
	if !m.statusErr || !strings.Contains(m.status, "--decisions") {
		t.Errorf("status = %q (err %v)", m.status, m.statusErr)
	}
	if h.has("agent prompt herr-nilsson-r user: merge mode") {
		t.Errorf("mode note sent though nothing was written: %v", h.calls)
	}
}

func readJSON(t *testing.T, path string) map[string]any {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var v map[string]any
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// fakeGate writes a ready-gate.sh that logs its arguments, prints out and
// exits with code; it returns the script and its log.
func fakeGate(t *testing.T, out string, code int) (string, string) {
	t.Helper()
	dir := t.TempDir()
	script, log := filepath.Join(dir, "ready-gate.sh"), filepath.Join(dir, "gate.log")
	body := fmt.Sprintf("#!/bin/sh\necho \"$*\" >> %q\nprintf '%%s\\n' %q\necho oops >&2\nexit %d\n", log, out, code)
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	return script, log
}

// e runs the ready gate with --yes, the user's override of the merge mode,
// and shows its outcome; no model is asked.
func TestDashEnqueueRunsTheGate(t *testing.T) {
	m, _, h := overviewTest(t)
	gate, log := fakeGate(t, "queued #43: CI green, no open threads", 0)
	m.ReadyGate = gate
	selectRow(t, m, "#43 CI ✗")
	key(t, m, "e")
	if !confirming(m) {
		t.Fatal("enqueue did not ask")
	}
	key(t, m, "y")
	if got := mustRead(t, log); got != "--yes 43\n" {
		t.Errorf("gate ran with %q", got)
	}
	if m.statusErr || m.status != "queued #43: CI green, no open threads" {
		t.Errorf("status = %q (err %v)", m.status, m.statusErr)
	}
	if h.has("agent prompt") {
		t.Errorf("enqueue messaged an agent: %v", h.calls)
	}

	m.ReadyGate, _ = fakeGate(t, "not-ready #43: CI: build failing; 1 unresolved review threads", 1)
	selectRow(t, m, "#43 CI ✗")
	key(t, m, "e")
	key(t, m, "y")
	if !m.statusErr || m.status != "not-ready #43: CI: build failing; 1 unresolved review threads" {
		t.Errorf("status = %q (err %v)", m.status, m.statusErr)
	}

	m.ReadyGate, _ = fakeGate(t, "", 2)
	selectRow(t, m, "#43 CI ✗")
	key(t, m, "e")
	key(t, m, "y")
	if !m.statusErr || !strings.Contains(m.status, "oops") {
		t.Errorf("a failed gate shows %q (err %v)", m.status, m.statusErr)
	}

	m.ReadyGate = ""
	selectRow(t, m, "#43 CI ✗")
	key(t, m, "e")
	key(t, m, "y")
	if !m.statusErr || !strings.Contains(m.status, "--train") {
		t.Errorf("no gate shows %q (err %v)", m.status, m.statusErr)
	}
}

// x turns auto-merge off and tells the PR's owner it is back: the session
// listing it (into its inbox when claimed), else herr-nilsson.
func TestDashDequeueTellsTheOwner(t *testing.T) {
	m, f, h := overviewTest(t)
	selectRow(t, m, "#42 Add feature")
	key(t, m, "x")
	key(t, m, "y")
	if f.called("pr merge 42 --disable-auto") != 1 || !h.has("agent prompt herr-nilsson-r user: pulled #42 off the train (auto-merge off); it is back with you") {
		t.Errorf("unowned dequeue: gh %v, herdr %v", f.writes(), h.calls)
	}

	m.ov.doc.Owners = map[int]string{42: "worker-b"}
	m.ovRebuild()
	selectRow(t, m, "#42 Add feature")
	key(t, m, "x")
	key(t, m, "y")
	if !h.has("agent prompt worker-b user: pulled #42") {
		t.Errorf("owners entry not told: %v", h.calls)
	}

	m.ov.doc.Owners = nil
	m.ov.doc.Kids[2].PR = 42 // stray-fix, adopted
	m.ovRebuild()
	selectRow(t, m, "#42 Add feature")
	key(t, m, "x")
	key(t, m, "y")
	if !h.has("agent prompt stray-fix user: pulled #42") {
		t.Errorf("adopted owner not told: %v", h.calls)
	}

	box := claimBox(t, "kid-a")
	m.ov.doc.Kids[0].PR = 42
	m.ovRebuild()
	selectRow(t, m, "#42 Add feature")
	key(t, m, "x")
	key(t, m, "y")
	inboxHolds(t, box, "user: pulled #42 off the train (auto-merge off); it is back with you")
}

func TestDashAutoMergeOffTrain(t *testing.T) {
	m, _, _ := overviewTest(t)
	if err := os.Remove(m.ov.trainPath); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	m.ovRebuild()
	s := screenText(m)
	for _, want := range []string{"○ no train yet", "the train: it is not running"} {
		if !strings.Contains(s, want) {
			t.Errorf("train card missing %q:\n%s", want, s)
		}
	}
	selectRow(t, m, "#42 Add feature")
	key(t, m, "x")
	if !confirming(m) {
		t.Error("dequeue not offered on a PR queued off the train")
	}
}

func TestDashStoppedTrainStillMarks(t *testing.T) {
	m, _, _ := overviewTest(t)
	p := m.ov.trainPath
	if err := os.WriteFile(p, []byte(`{"version":1,"repo":"o/r","running":false,"queue":[{"pr":42,"title":"Add feature"}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "■ train stopped") || !strings.Contains(s, "1 #42 Add feature") {
		t.Errorf("stopped train lost its marks:\n%s", s)
	}
}

func TestDashScrollReachesBothEnds(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.Update(tea.WindowSizeMsg{Width: 120, Height: 14})
	m.cur = m.selectable(len(m.rows)-1, -1)
	if s := screenText(m); !strings.Contains(s, "#9 Untriaged thing") {
		t.Errorf("last row not in view:\n%s", s)
	}
	m.cur = m.selectable(0, 1)
	if s := screenText(m); !strings.Contains(s, "● train · safe-only") {
		t.Errorf("merge mode not in view at the first row:\n%s", s)
	}
}

func TestDashRemoteWaitAndRepoAgent(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ov.doc.Waiting[0].Machine = "box"
	m.ov.doc.Repo = "o/other"
	m.ovRebuild()
	if got := m.nilssonAgent(); got != "herr-nilsson-other" {
		t.Errorf("nilssonAgent = %q, want the JSON's repo", got)
	}
	selectRow(t, m, "approve the schema")
	key(t, m, "enter")
	if !strings.Contains(m.status, "on box: tab kid-a") {
		t.Errorf("status = %q", m.status)
	}
}

func TestDashHerdrErrorsPerMachine(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ovSetErr("box", errors.New("box unreachable"))
	m.ovSetTabs("", nil, nil)
	if s := screenText(m); !strings.Contains(s, "box: box unreachable") {
		t.Errorf("local success cleared box's error:\n%s", s)
	}
	m.ovSetTabs("box", nil, nil)
	if s := screenText(m); strings.Contains(s, "box unreachable") {
		t.Errorf("box's success kept its error:\n%s", s)
	}
}

func TestDashLiveWaiting(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ovSetTabs("", []nilsson.Tab{
		{ID: "w:t2", Pos: 2, Label: "kid-a", Status: "blocked", Agents: []string{"kid-a"}}, // listed by nilsson
		{ID: "w:t3", Pos: 3, Label: "kid-b", Status: "blocked", Agents: []string{"kid-b"}},
		{ID: "w:t4", Pos: 4, Label: "wizard: gh-secret"},
		{ID: "w:t5", Pos: 5, Label: "kid-c", Status: "working", Agents: []string{"kid-c"}},
	}, nil)
	s := screenText(m)
	for _, want := range []string{"  approve the schema              [2] kid-a", "unranked: found by tingfinn", "  kid-b is blocked, waits on you  [3] kid-b", "  run the wizard                  [4] wizard: gh-secret"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	if strings.Contains(s, "kid-a is blocked") || strings.Contains(s, "kid-c is") {
		t.Errorf("listed or working tab shown as live waiting:\n%s", s)
	}
	selectRow(t, m, "kid-b is blocked")
	key(t, m, "a")
	if s := screenText(m); !strings.Contains(s, "Answer: kid-b is blocked") {
		t.Errorf("a on a live waiting item opens no answer form:\n%s", s)
	}
}

// claimBox makes name's mailbox, claimed by a pane, as mail.sh claim would.
func claimBox(t *testing.T, name string) string {
	t.Helper()
	box := filepath.Join(nilsson.MailRoot(), name)
	for _, d := range []string{"tmp", "new", "cur"} {
		if err := os.MkdirAll(filepath.Join(box, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(box, "pane"), []byte("w1:p1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return box
}

// inboxHolds fails unless box holds exactly one message, want.
func inboxHolds(t *testing.T, box, want string) {
	t.Helper()
	got, _ := filepath.Glob(filepath.Join(box, "new", "*.msg"))
	if len(got) != 1 {
		t.Fatalf("inbox %s holds %v", box, got)
	}
	if b, _ := os.ReadFile(got[0]); string(b) != want {
		t.Errorf("inbox message = %q, want %q", b, want)
	}
}

// The user talks to herr-nilsson only: M goes to herr-nilsson, and N is gone.
// With no row selected the message goes as typed, with how to reply.
func TestDashMessageGoesToHerrNilssonOnly(t *testing.T) {
	m, _, h := overviewTest(t)
	hn := claimBox(t, "herr-nilsson-r")
	m.cur = -1
	key(t, m, "M")
	key(t, m, "hi boss")
	key(t, m, "ctrl+s")
	if got := inbox(t, hn); !strings.HasPrefix(got, "hi boss\n\n(board message 1 ") || h.has("agent prompt") {
		t.Errorf("M did not reach herr-nilsson's inbox: %q %v", got, h.calls)
	}
	m.cur = -1
	key(t, m, "N")
	if m.modal != nil {
		t.Error("N still opens a message")
	}
}

// M names the selected row, so herr-nilsson knows which task the user asks
// about without the user retyping it. An a answer goes to the session whose tab
// the item names, and herr-nilsson is told; to herr-nilsson alone when no
// session has that tab.
func TestDashMessageAboutRow(t *testing.T) {
	m, _, h := overviewTest(t)
	hn := claimBox(t, "herr-nilsson-r")
	selectRow(t, m, "#43 CI ✗")
	key(t, m, "M")
	if s := screenText(m); !strings.Contains(s, "Message herr-nilsson-r about PR #43") {
		t.Errorf("compose title does not name the row:\n%s", s)
	}
	key(t, m, "why red?")
	key(t, m, "ctrl+s")
	if got := inbox(t, hn); !strings.HasPrefix(got, "user about PR #43 (▶ #5 Overview tab ●○○ 1/3 ● kid-a [2] #43 CI ✗ with you: approve the schema)\n\nwhy red?\n\n") {
		t.Errorf("M on a PR row did not send the PR's reference: %q", got)
	}
	selectRow(t, m, "approve the schema")
	key(t, m, "M")
	key(t, m, "which schema?")
	key(t, m, "ctrl+s")
	if got := inbox(t, hn); !strings.HasPrefix(got, "user about waiting item ▶ kid-a (approve the schema)\n\nwhich schema?\n\n") {
		t.Errorf("M on a waiting item did not send its reference: %q", got)
	}
	// Without an inbox, a goes through herdr.
	if err := os.RemoveAll(hn); err != nil {
		t.Fatal(err)
	}
	selectRow(t, m, "approve the schema")
	key(t, m, "a")
	key(t, m, "yes")
	key(t, m, "ctrl+s")
	for _, want := range []string{
		"agent prompt kid-a user answers ▶ kid-a: approve the schema\n\nyes",
		"agent prompt herr-nilsson-r user answers ▶ kid-a: approve the schema (also sent to kid-a)\n\nyes",
	} {
		if !h.has(want) {
			t.Errorf("a did not send %q: %v", want, h.calls)
		}
	}
	if s := screenText(m); !strings.Contains(s, "answer sent to kid-a and herr-nilsson-r") {
		t.Errorf("a does not say where it went:\n%s", s)
	}
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "you: rotate keys", What: "rotate now?"}}
	m.ovRebuild()
	selectRow(t, m, "rotate now?")
	key(t, m, "a")
	key(t, m, "no")
	key(t, m, "ctrl+s")
	if !h.has("agent prompt herr-nilsson-r user answers ▶ you: rotate keys: rotate now?\n\nno") {
		t.Errorf("a on a tab no session has did not reach herr-nilsson: %v", h.calls)
	}
}

// The answer to another session's item lands in its inbox, and herr-nilsson's
// copy in his.
func TestDashAnswerInboxes(t *testing.T) {
	m, _, h := overviewTest(t)
	kid, hn := claimBox(t, "kid-a"), claimBox(t, "herr-nilsson-r")
	selectRow(t, m, "approve the schema")
	key(t, m, "a")
	key(t, m, "yes")
	key(t, m, "ctrl+s")
	inboxHolds(t, kid, "user answers ▶ kid-a: approve the schema\n\nyes")
	inboxHolds(t, hn, "user answers ▶ kid-a: approve the schema (also sent to kid-a)\n\nyes")
	for _, c := range h.calls {
		if strings.HasPrefix(c, "agent prompt") {
			t.Errorf("typed into a pane: %s", c)
		}
	}
}

// An answer the session did not get still reaches herr-nilsson, and both he and
// the status line say the session did not get it.
func TestDashAnswerNotDelivered(t *testing.T) {
	m, _, h := overviewTest(t)
	h.fail = "agent prompt kid-a"
	selectRow(t, m, "approve the schema")
	key(t, m, "a")
	key(t, m, "yes")
	key(t, m, "ctrl+s")
	want := "agent prompt herr-nilsson-r user answers ▶ kid-a: approve the schema (kid-a did NOT get it: herdr failed)\n\nyes"
	if !h.has(want) {
		t.Errorf("herr-nilsson was not told %q: %v", want, h.calls)
	}
	if s := screenText(m); !strings.Contains(s, "kid-a did not get your answer (herdr failed); sent to herr-nilsson-r") {
		t.Errorf("the status does not say so:\n%s", s)
	}
	if m.modal != nil {
		t.Errorf("a box is open after herr-nilsson got the answer")
	}
}

// An answer only the session got opens no box: sending again would give it twice.
func TestDashAnswerOnlyTheAskerGot(t *testing.T) {
	m, _, h := overviewTest(t)
	h.fail = "agent prompt herr-nilsson-r"
	selectRow(t, m, "approve the schema")
	key(t, m, "a")
	key(t, m, "yes")
	key(t, m, "ctrl+s")
	if s := screenText(m); !strings.Contains(s, "answer sent to kid-a; herr-nilsson-r did not get it (herdr failed)") {
		t.Errorf("the status does not say so:\n%s", s)
	}
	if m.modal != nil {
		t.Errorf("a box is open after kid-a got the answer")
	}
}

// An answer nobody got comes back in its box, as a message M could not send does.
func TestDashAnswerNobodyGot(t *testing.T) {
	m, _, h := overviewTest(t)
	h.fail = "agent prompt"
	selectRow(t, m, "approve the schema")
	key(t, m, "a")
	key(t, m, "keep this text")
	key(t, m, "ctrl+s")
	s := screenText(m)
	for _, want := range []string{"Answer: approve the schema", "keep this text", "herdr failed"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	if m.busy != 0 {
		t.Errorf("busy = %d", m.busy)
	}
}

// Another box opened while the answer was on its way is left alone; the answer's
// box comes back once it closed.
func TestDashAnswerNobodyGotWaitsForTheOpenBox(t *testing.T) {
	m, _, h := overviewTest(t)
	h.fail = "agent prompt"
	selectRow(t, m, "approve the schema")
	key(t, m, "a")
	key(t, m, "keep this text")
	_, send := m.Update(tea.KeyMsg{Type: tea.KeyCtrlS})
	m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("M")})
	other := m.modal
	_, again := m.Update(send())
	if m.modal != other {
		t.Fatalf("the open box was replaced:\n%s", screenText(m))
	}
	m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m.Update(again()) // the timer drive would skip
	if s := screenText(m); !strings.Contains(s, "keep this text") {
		t.Errorf("the answer is lost:\n%s", s)
	}
}

// With inboxes claimed, M lands in herr-nilsson's and x's note in the owning
// kid's: nothing is typed into a pane where the user may be writing.
func TestDashMessageInboxes(t *testing.T) {
	m, _, h := overviewTest(t)
	kid, hn := claimBox(t, "kid-a"), claimBox(t, "herr-nilsson-r")
	m.cur = -1
	key(t, m, "M")
	key(t, m, "to the boss")
	key(t, m, "ctrl+s")
	m.ov.doc.Kids[0].PR = 42
	m.ovRebuild()
	selectRow(t, m, "#42 Add feature")
	key(t, m, "x")
	key(t, m, "y")
	if h.has("agent prompt") {
		t.Errorf("a message was typed into a pane: %v", h.calls)
	}
	inboxHolds(t, kid, "user: pulled #42 off the train (auto-merge off); it is back with you")
	if got := inbox(t, hn); !strings.HasPrefix(got, "to the boss\n\n(board message 1 ") {
		t.Errorf("M's inbox message = %q", got)
	}
}

// A PR nobody on the board files holds is dangling, in red; one a kid,
// the owners map, a waiting item or the train holds names its owner.
func TestDashDanglingPRs(t *testing.T) {
	m, _, _ := overviewTest(t)
	s := screenText(m)
	for _, want := range []string{"! #44 Orphan       ready   needs an owner", "● kid-a [2]  #43 CI ✗"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
	m.ov.doc.Owners = map[int]string{44: "spec7-owner"}
	m.ovRebuild()
	if s := screenText(m); strings.Contains(s, "! #44") || !strings.Contains(s, "#44 Orphan       ready   the ready gate: safe-only") {
		t.Errorf("owners entry not shown:\n%s", s)
	}
	// The merge train's order: the owners entry comes before an adopted session listing the PR.
	m.ov.doc.Kids[2].PR = 44 // stray-fix, adopted
	if got := m.prOwner(gh.OpenPR{Number: 44}, m.prSet()); got != "spec7-owner" {
		t.Errorf("owner = %q, want the owners entry before the adopted session", got)
	}
	m.ov.doc.Owners = nil
	if got := m.prOwner(gh.OpenPR{Number: 44}, m.prSet()); got != "stray-fix" {
		t.Errorf("owner = %q, want the adopted session", got)
	}
	// A session's PR sits on the session's line, not left over.
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "? Hotfix login  #44 ready") || strings.Contains(s, "carl ·") {
		t.Errorf("adopted session's PR not on its line:\n%s", s)
	}
	m.ov.doc.Kids[2].PR = 0
	m.ov.doc.Waiting = append(m.ov.doc.Waiting, nilsson.Waiting{Tab: "herr-nilsson-r", What: "close #44?", PR: 44})
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "  #44 Orphan       ready   the ready gate: safe-only") {
		t.Errorf("waiting item does not own its PR:\n%s", s)
	}
	m.ov.doc = nil
	m.ovRebuild()
	if s := screenText(m); strings.Contains(s, "dangling") {
		t.Errorf("dangling without the board files:\n%s", s)
	}
}

// Communication follows the org chart: no key messages a worker session
// directly, so there is no m.
// A spec session herr-nilsson started is on the board as a kid, so it never dangles.
func TestDashSpecSessionRow(t *testing.T) {
	m, _, _ := overviewTest(t)
	if s := screenText(m); !strings.Contains(s, "? Search        —  no tab  grill-search · spec: Search") {
		t.Errorf("spec session row missing:\n%s", s)
	}
}

func TestDashNoDirectWorkerMessage(t *testing.T) {
	m, _, h := overviewTest(t)
	selectRow(t, m, "[2] kid-a")
	key(t, m, "m")
	if m.modal != nil || h.has("agent prompt kid-a") {
		t.Errorf("m still messages a kid: %v", h.calls)
	}
	for _, a := range actions {
		if a.key == "m" || a.key == "N" {
			t.Errorf("key %s is back", a.key)
		}
	}
}

// reads decisions and sessions files: herr-nilsson's decisions and the
// dispatcher's sessions render as one board.
func TestDashReadsDecisionsAndSessionsFiles(t *testing.T) {
	m, _, _ := overviewTest(t)
	s := screenText(m)
	for _, want := range []string{
		"  approve the schema  [2] kid-a",                                      // waiting, from the decisions file
		"▶ #5 Overview tab  ●○○ 1/3  ● kid-a [2]  #43 CI ✗  with you: approve", // a kid, from the sessions file, on its board issue
		"? Hotfix login  —  no tab  stray-fix",                                 // an adopted kid, from the decisions file
	} {
		if !strings.Contains(s, want) {
			t.Errorf("board missing %q:\n%s", want, s)
		}
	}
	snap := New(m.c, "o/r", m.ov.decisions, m.ov.sessions)
	snap.herdr = m.herdr
	out := snap.Snapshot()
	for _, want := range []string{"goal: ship the dashboard", "merge mode: safe-only (set 2026-12-18)",
		"● [2] kid-a · working · #5 Overview tab · working · PR #43",
		"stray-fix (no tab) · adopted · Hotfix login · working", "1. actions (parallel with docs)"} {
		if !strings.Contains(out, want) {
			t.Errorf("snapshot missing %q:\n%s", want, out)
		}
	}
}

// A missing board file renders as empty, not as an error.
func TestDashMissingBoardFileIsEmpty(t *testing.T) {
	for _, c := range []struct{ name, decisions, sessions, want, gone string }{
		{"no sessions file", decisionsJSON, "", "  approve the schema  [2] kid-a", "Overview tab"},
		{"no decisions file", "", sessionsJSON, "● #5 Overview tab", "Waiting on you ·"},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("XDG_STATE_HOME", dir)
			dp, sp := boardFiles(t, dir, c.decisions, c.sessions)
			m := New(gh.New(&fakeRunner{empty: true}, "o/r"), "o/r", dp, sp)
			m.herdr = nilsson.Herdr{Run: (&fakeHerdr{}).run}
			m.Update(tea.WindowSizeMsg{Width: 120, Height: 60})
			drive(t, m, m.Init())
			s := screenText(m)
			if !strings.Contains(s, c.want) || strings.Contains(s, c.gone) {
				t.Errorf("want %q without %q:\n%s", c.want, c.gone, s)
			}
			for _, bad := range []string{"✘ ", "no such file", "waiting for"} {
				if strings.Contains(s, bad) {
					t.Errorf("missing file shows %q:\n%s", bad, s)
				}
			}
		})
	}
}

// A board file tingfinn cannot read shows its error instead of the board.
func TestDashBoardFileErrorShows(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_STATE_HOME", dir)
	dp, sp := boardFiles(t, dir, decisionsJSON, `{"version":2}`)
	m := New(gh.New(&fakeRunner{empty: true}, "o/r"), "o/r", dp, sp)
	m.herdr = nilsson.Herdr{Run: (&fakeHerdr{}).run}
	m.Update(tea.WindowSizeMsg{Width: 120, Height: 60})
	drive(t, m, m.Init())
	if s := screenText(m); !strings.Contains(s, "o_r.sessions.json: schema version 2, tingfinn reads 1") {
		t.Errorf("board file error not shown:\n%s", s)
	}
}

func TestSnapshot(t *testing.T) {
	m, _, _ := overviewTest(t)
	m2 := New(m.c, "o/r", m.ov.decisions, m.ov.sessions)
	m2.herdr = m.herdr
	s := m2.Snapshot()
	for _, want := range []string{"# tingfinn · o/r · herr-nilsson-r", "## Waiting on you", "1. approve the schema · urgency not set · tab [2] kid-a · task #5 · unblocks kid-a on #5 · waited", "from mail: kid-a 2020-01-01 schema question",
		"## Upcoming · 2", "· wizard: stripe keys  ← kid-a PR #43 merged",
		"## Current activity", "● [2] kid-a · working", "## Open PRs", "! #44 Orphan (carl) · dangling: no owner, ready",
		"## Merge train", "1. #42 Add feature", "## Needs triage", "#9 Untriaged thing", "## Plan ahead",
		// What the screen leaves out, agents still read here.
		"merge mode: safe-only (set 2026-12-18)", "● [2] kid-a · working · #5 Overview tab · working · PR #43", "build it → next: write tests",
		"grill-search (no tab) · spec session · Search · grilling", "1. actions (parallel with docs)", "next to land: #42", "last merged: #40"} {
		if !strings.Contains(s, want) {
			t.Errorf("snapshot missing %q:\n%s", want, s)
		}
	}
	if strings.Contains(s, "\x1b") {
		t.Errorf("snapshot has escape sequences:\n%q", s)
	}
}

func TestDashHelpListsActions(t *testing.T) {
	m, _, _ := overviewTest(t)
	key(t, m, "?")
	s := screenText(m)
	for _, a := range actions {
		if !strings.Contains(s, a.label) {
			t.Errorf("help lacks %q:\n%s", a.label, s)
		}
	}
}

// helpers

type fakeRunner struct {
	mu     sync.Mutex
	calls  []string
	empty  bool
	canned map[string]string // prefix of the joined args → output
	fail   string            // a prefix of the joined args that fails
}

func (f *fakeRunner) Run(_ context.Context, args ...string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	joined := strings.Join(args, " ")
	f.calls = append(f.calls, joined)
	if f.fail != "" && strings.HasPrefix(joined, f.fail) {
		return nil, errors.New("gh failed")
	}
	for prefix, o := range f.canned {
		if strings.HasPrefix(joined, prefix) {
			return []byte(o), nil
		}
	}
	switch {
	case f.empty && args[0] == "api":
		return []byte(`{"data":{"repository":{"pullRequests":{"nodes":[]}}}}`), nil
	case f.empty && len(args) > 1 && args[1] == "list":
		return []byte(`[]`), nil
	}
	return nil, nil
}

func (f *fakeRunner) called(c string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, x := range f.calls {
		if strings.HasPrefix(x, c) {
			n++
		}
	}
	return n
}

func (f *fakeRunner) writes() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, c := range f.calls {
		if !strings.Contains(c, " list ") && !strings.HasPrefix(c, "api graphql") && !strings.HasPrefix(c, "api repos/") {
			out = append(out, c)
		}
	}
	return out
}

// isTimer reports whether cmd only waits: a tea.Tick or a text cursor's blink.
func isTimer(cmd tea.Cmd) bool {
	name := runtime.FuncForPC(reflect.ValueOf(cmd).Pointer()).Name()
	return strings.Contains(name, "bubbletea.Tick.") || strings.Contains(name, ".BlinkCmd.")
}

// drive runs cmd and feeds the messages it returns back into m, skipping timers.
// Any other command gets time to finish, so a slow machine drops no message.
func drive(t *testing.T, m *Model, cmd tea.Cmd) {
	t.Helper()
	if cmd == nil || isTimer(cmd) {
		return
	}
	ch := make(chan tea.Msg, 1)
	go func() { ch <- cmd() }()
	var msg tea.Msg
	select {
	case msg = <-ch:
	case <-time.After(10 * time.Second):
		t.Fatalf("command %s did not finish", runtime.FuncForPC(reflect.ValueOf(cmd).Pointer()).Name())
	}
	switch msg := msg.(type) {
	case tea.BatchMsg:
		for _, c := range msg {
			drive(t, m, c)
		}
	case actionMsg, statusMsg, applyMsg:
		_, next := m.Update(msg)
		drive(t, m, next)
	}
}

func key(t *testing.T, m *Model, k string) {
	t.Helper()
	var msg tea.KeyMsg
	switch k {
	case "enter":
		msg = tea.KeyMsg{Type: tea.KeyEnter}
	case "esc":
		msg = tea.KeyMsg{Type: tea.KeyEsc}
	case "tab":
		msg = tea.KeyMsg{Type: tea.KeyTab}
	case "ctrl+s":
		msg = tea.KeyMsg{Type: tea.KeyCtrlS}
	case "up":
		msg = tea.KeyMsg{Type: tea.KeyUp}
	case "down":
		msg = tea.KeyMsg{Type: tea.KeyDown}
	default:
		msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)}
	}
	_, cmd := m.Update(msg)
	drive(t, m, cmd)
}

// screenText is the screen without colour or the pane's side borders.
func screenText(m *Model) string {
	lines := strings.Split(ansi.Strip(m.View()), "\n")
	for i, l := range lines {
		lines[i] = strings.TrimRight(strings.Trim(l, "│"), " ")
	}
	return strings.Join(lines, "\n")
}

// confirming reports whether a y/n confirm is open.
func confirming(m *Model) bool {
	_, ok := m.modal.(*confirmModal)
	return ok
}

func TestQuitStopsTheTrainOnlyAfterAConfirmWhenPRsAreQueued(t *testing.T) {
	quits := func(m *Model, k string) bool {
		_, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)})
		if cmd == nil {
			return false
		}
		_, ok := cmd().(tea.QuitMsg)
		return ok
	}
	m, _, _ := overviewTest(t)
	if !quits(m, "q") {
		t.Error("q without a train of its own should quit at once")
	}
	m.RunsTrain = true
	if quits(m, "q") || !confirming(m) || !strings.Contains(screenText(m), "stop the merge train with 1 PRs queued") {
		t.Fatalf("q with PRs queued should ask first:\n%s", screenText(m))
	}
	if quits(m, "n") || confirming(m) {
		t.Error("n should cancel the quit")
	}
	quits(m, "q")
	if !quits(m, "y") {
		t.Error("y should quit")
	}
	m.ov.train.Running = false
	if !quits(m, "q") {
		t.Error("q with the train stopped should quit at once")
	}
	m.ov.train.Running, m.ov.train.Queue = true, nil
	if !quits(m, "q") {
		t.Error("q with an empty queue should quit at once")
	}
}

// The dashboard's first card is herr-nilsson's capacity.sh, its loads as bars,
// red on hold; the snapshot leads with its line. Without --capacity there is none.
func TestDashCapacityLine(t *testing.T) {
	m, _, _ := overviewTest(t)
	if strings.Contains(screenText(m), "CAPACITY") {
		t.Errorf("capacity card without --capacity:\n%s", screenText(m))
	}
	m.CapacityScript = "cap.sh"
	hold, usage := false, "unknown"
	m.capacity = func(_ context.Context, script string) (string, bool, error) {
		if hold {
			return "heavy 2/2 busy, 1 waiting · verdict: hold (heavy line)", true, nil
		}
		return "heavy 0/2 busy, 0 waiting · usage window " + usage + " · verdict: go", false, nil
	}
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "CAPACITY  checking…") {
		t.Errorf("no checking capacity card:\n%s", s)
	}
	drive(t, m, m.ovLoad(false, true))
	if s := screenText(m); !strings.Contains(s, "CAPACITY  ● go") || !strings.Contains(s, "heavy ░░░░░░░ 0/2") {
		t.Errorf("no capacity card:\n%s", s)
	}
	if s := screenText(m); !strings.Contains(s, "usage window unknown") {
		t.Errorf("an unknown usage window is not shown:\n%s", s)
	}
	usage = "34%"
	drive(t, m, m.ovLoad(false, true))
	if s := screenText(m); !strings.Contains(s, "5h    ██░░░░░ 34%") {
		t.Errorf("no usage window bar:\n%s", s)
	}
	hold = true
	drive(t, m, m.ovLoad(false, true))
	if r := screenText(m); !strings.Contains(r, "CAPACITY  ▲ hold") || !strings.Contains(r, "heavy ███████ 2/2 +1") || !strings.Contains(r, "hold (heavy line)") {
		t.Errorf("first row = %s, want the hold card", r)
	}
	m2 := New(m.c, "o/r", m.ov.decisions, m.ov.sessions)
	m2.herdr, m2.CapacityScript, m2.capacity = m.herdr, "cap.sh", m.capacity
	if s := m2.Snapshot(); !strings.HasPrefix(s, "# tingfinn · o/r · herr-nilsson-r · session cap 10\ncapacity: heavy 2/2 busy, 1 waiting · verdict: hold (heavy line)\n") {
		t.Errorf("snapshot does not lead with the capacity line:\n%s", s)
	}
	m.capacity = func(context.Context, string) (string, bool, error) { return "", false, errors.New("boom") }
	drive(t, m, m.ovLoad(false, true))
	if s := screenText(m); !strings.Contains(s, "capacity: boom") {
		t.Errorf("capacity error not shown:\n%s", s)
	}
}

// Capacity reads capacity.sh's line and maps exit 1 to hold, any other
// failure to an error.
func TestCapacityRunsTheScript(t *testing.T) {
	dir := t.TempDir()
	script := func(body string) string {
		p := filepath.Join(dir, fmt.Sprintf("c%d.sh", len(body)))
		if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	cx := context.Background()
	if line, hold, err := Capacity(cx, script("echo 'x · verdict: go'")); line != "x · verdict: go" || hold || err != nil {
		t.Errorf("go: %q %v %v", line, hold, err)
	}
	if line, hold, err := Capacity(cx, script("echo 'x · verdict: hold (mem 5G)'; exit 1")); line != "x · verdict: hold (mem 5G)" || !hold || err != nil {
		t.Errorf("hold: %q %v %v", line, hold, err)
	}
	if _, _, err := Capacity(cx, script("exit 3")); err == nil {
		t.Error("exit 3 is no error")
	}
}

// A needs-human PR is held for verification: never dangling, never shown as
// ready or queued.
func TestDashNeedsHumanHeldForVerification(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ov.prs = append(m.ov.prs, gh.OpenPR{Number: 50, Title: "Dark mode", Author: "ann", Labels: []string{"ui", "needs-human"}},
		gh.OpenPR{Number: 51, Title: "Queued look", Author: "ann", AutoMerge: true, Labels: []string{"needs-human"}})
	m.Update(tea.WindowSizeMsg{Width: 120, Height: 80})
	s := screenText(m)
	for _, want := range []string{"#50 Dark mode    review  you to verify it", "#51 Queued look  queued  the train: not in its queue"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q:\n%s", want, s)
		}
	}
}

func TestOpenPRsReadsLabels(t *testing.T) {
	f := &fakeRunner{canned: map[string]string{"api graphql": `{"data":{"repository":{"pullRequests":{"nodes":[{"number":7,"title":"x","author":{"login":"a"},"mergeStateStatus":"CLEAN","commits":{"nodes":[]},"reviewThreads":{"nodes":[]},"labels":{"nodes":[{"name":"needs-human"}]}}]}}}}`}}
	prs, _, err := gh.New(f, "o/r").OpenPRs(context.Background())
	if err != nil || len(prs) != 1 || !prs[0].HasLabel("needs-human") || prs[0].HasLabel("ui") {
		t.Errorf("OpenPRs = %+v, %v", prs, err)
	}
}

// pi renames a session's tab after its title; a waiting row still finds the
// tab by the agent name running in it.
func TestDashWaitingRowFindsRenamedTab(t *testing.T) {
	m, _, h := overviewTest(t)
	m.ov.doc.Waiting[0].Tab = "kid-a"
	m.ov.tabs[""][1].Label = "Overview tab: build it"
	m.ovRebuild()
	s := screenText(m)
	if !strings.Contains(s, "  approve the schema  [2] Overview tab: build it") {
		t.Errorf("row lost its tab after the rename:\n%s", s)
	}
	selectRow(t, m, "approve the schema")
	key(t, m, "enter")
	if !h.has("tab focus w:t2") {
		t.Errorf("enter did not focus the renamed tab: %v", h.calls)
	}
}

// A waiting row whose tab is not live is flagged, so a bare script path
// with nowhere to run it stands out.
func TestDashWaitingRowFlagsMissingTab(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ov.doc.Waiting[0].Tab = "wizard: gone"
	m.ovRebuild()
	if s := screenText(m); strings.Contains(s, "no live tab") {
		t.Errorf("row flagged before the other workspaces were read:\n%s", s)
	}
	drive(t, m, m.ovLoad(true, false))
	if s := screenText(m); !strings.Contains(s, "○ approve the schema  no live tab: wizard: gone") {
		t.Errorf("row with no live tab was not flagged:\n%s", s)
	}
	// Enter on it does nothing: no session to go to.
	selectRow(t, m, "approve the schema")
	key(t, m, "enter")
	if m.status != "" {
		t.Errorf("enter on a row with no live tab said %q", m.status)
	}
}

// A tab left open after its session finished or its agent exited is flagged,
// so it stands out from the live ones.
func TestDashFinishedSessionTabIsFlagged(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.ov.doc.Kids[0].State = "done"
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "finished, close the tab") {
		t.Errorf("finished session's tab was not flagged:\n%s", s)
	}
	m.ov.doc.Kids[0].State = "working"
	m.ov.tabs[""][1].Agents = nil
	m.ov.tabs[""][1].Label = "kid-a"
	m.ovRebuild()
	if s := screenText(m); !strings.Contains(s, "● kid-a [2]  #43 CI ✗  with you: approve the schema · agent gone") {
		t.Errorf("tab without its agent was not flagged:\n%s", s)
	}
}

func mustRead(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// t whose note cannot reach herr-nilsson still set the mode, and says both.
func TestDashMergeModeTellFails(t *testing.T) {
	m, _, _ := overviewTest(t)
	m.herdr = nilsson.Herdr{Run: func(context.Context, ...string) ([]byte, error) { return nil, errors.New("herdr down") }}
	key(t, m, "t")
	key(t, m, "down")
	key(t, m, "enter")
	key(t, m, "y")
	if !m.statusErr || !strings.Contains(m.status, "merge mode none set, but telling herr-nilsson-r failed: herdr down") {
		t.Errorf("status = %q (err %v)", m.status, m.statusErr)
	}
}
