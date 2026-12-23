package dash

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// waitsGH is gh where the issues in closed are closed and those in merged are
// open with a merged PR; every other issue is open. down fails the lookups.
type waitsGH struct {
	*fakeRunner
	closed, merged map[string]bool
	down           bool
}

func (g *waitsGH) Run(ctx context.Context, args ...string) ([]byte, error) {
	if len(args) < 4 || !strings.Contains(args[3], "issueOrPullRequest") {
		return g.fakeRunner.Run(ctx, args...)
	}
	if g.down {
		return []byte(`{"errors":[{"message":"rate limited"}]}`), nil
	}
	n := strings.TrimPrefix(args[len(args)-1], "n=")
	state, pr := "OPEN", ""
	if g.closed[n] {
		state = "CLOSED"
	}
	if g.merged[n] {
		pr = `{"state":"MERGED"}`
	}
	return []byte(`{"data":{"repository":{"issueOrPullRequest":{"issueState":"` + state +
		`","closedByPullRequestsReferences":{"nodes":[` + pr + `]}}}}}`), nil
}

func newWaitsGH(closed ...string) *waitsGH {
	g := &waitsGH{fakeRunner: &fakeRunner{empty: true, canned: map[string]string{}}, closed: map[string]bool{}, merged: map[string]bool{}}
	for _, n := range closed {
		g.closed[n] = true
	}
	return g
}

// snapshotOf is the Upcoming section of a fresh board on b's files.
func snapshotOf(t *testing.T, b board, g *waitsGH) string {
	t.Helper()
	m := New(gh.New(g, "o/r"), "o/r", b.path, "")
	m.herdr = nilsson.Herdr{Run: (&fakeHerdr{}).run}
	_, up, ok := strings.Cut(m.Snapshot(), "## Upcoming")
	if !ok {
		t.Fatal("no Upcoming section")
	}
	up, _, _ = strings.Cut(up, "\n## ")
	return up
}

func upLineOf(t *testing.T, snap, issue string) string {
	t.Helper()
	for _, l := range strings.Split(snap, "\n") {
		if _, rest, ok := strings.Cut(l, "#"+issue+" item"); ok {
			return rest
		}
	}
	t.Fatalf("no line for #%s in:\n%s", issue, snap)
	return ""
}

func TestAMergeWaitIsOverWhenItsIssueClosedOrItsPRMerged(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	b := newBoard(t, cmdHerdr{})
	b.ok("upcoming", "add", "--issue", "60", "--what", "item", "--after", "7:merge")
	b.ok("upcoming", "add", "--issue", "61", "--what", "item", "--after", "8:merge", "--gate", "your window")
	b.ok("upcoming", "add", "--issue", "62", "--what", "item", "--after", "9:merge")
	before, _ := os.ReadFile(b.path)
	g := newWaitsGH("7") // on no Priority board
	g.merged["8"] = true
	snap := snapshotOf(t, b, g)
	if l := upLineOf(t, snap, "60"); strings.Contains(l, "#7") {
		t.Errorf("wait on closed #7 still shows: %q", l)
	}
	if l := upLineOf(t, snap, "61"); strings.Contains(l, "#8") || !strings.Contains(l, "your window") {
		t.Errorf("want the gate alone: %q", l)
	}
	if l := upLineOf(t, snap, "62"); !strings.Contains(l, "#9 merge") {
		t.Errorf("wait on open #9 gone: %q", l)
	}
	if after, _ := os.ReadFile(b.path); string(after) != string(before) {
		t.Errorf("the decisions file was rewritten:\n%s", after)
	}
}

func TestWaitsForNoLongerCountsOnceTheLastAfterIsOver(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	b := newBoard(t, cmdHerdr{})
	b.ok("upcoming", "add", "--issue", "60", "--what", "item", "--after", "7:merge", "--waits-for", "#7 merged")
	b.ok("upcoming", "add", "--issue", "61", "--what", "item", "--after", "7:merge", "--gate", "your window", "--waits-for", "#7 merged")
	b.ok("upcoming", "add", "--issue", "62", "--what", "item", "--after", "9:merge", "--waits-for", "the registrar")
	b.ok("upcoming", "add", "--issue", "63", "--what", "item", "--waits-for", "the DNS change")
	g := newWaitsGH("7")
	snap := snapshotOf(t, b, g)
	if l := upLineOf(t, snap, "60"); strings.Contains(l, "#7") {
		t.Errorf("waits_for still shows: %q", l)
	}
	if l := upLineOf(t, snap, "61"); strings.Contains(l, "#7") || !strings.Contains(l, "your window") {
		t.Errorf("want the gate alone: %q", l)
	}
	if l := upLineOf(t, snap, "62"); !strings.Contains(l, "the registrar") {
		t.Errorf("an open after hides waits_for: %q", l)
	}
	if l := upLineOf(t, snap, "63"); !strings.Contains(l, "← the DNS change") {
		t.Errorf("an item without an after: %q", l)
	}

	m := New(gh.New(g, "o/r"), "o/r", b.path, "")
	m.ovFiles(true)
	drive(t, m, m.ovLoad(false, true))
	screen := &ovBuilder{w: 120}
	screen.upcomingRows(m.ov.doc, nil)
	var lines []string
	for _, r := range screen.rows {
		lines = append(lines, r.lines...)
	}
	if s := strings.Join(lines, "\n"); strings.Contains(s, "#7 merged") || !strings.Contains(s, "the DNS change") {
		t.Errorf("screen:\n%s", s)
	}
	for _, u := range m.ov.doc.Upcoming[:2] {
		if n := upcomingNote(u); strings.Contains(n, "#7 merged") {
			t.Errorf("Priority board note %q", n)
		}
	}
}

func TestAnApplyWaitIsOverOnlyWhenItsStageIsRecorded(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	b := newBoard(t, cmdHerdr{})
	b.ok("upcoming", "add", "--issue", "60", "--what", "item", "--after", "7:apply")
	b.ok("upcoming", "add", "--issue", "61", "--what", "item", "--after", "7:apply:staging")
	g := newWaitsGH("7")
	snap := snapshotOf(t, b, g)
	if a, s := upLineOf(t, snap, "60"), upLineOf(t, snap, "61"); !strings.Contains(a, "#7 apply") || !strings.Contains(s, "#7 apply:staging") {
		t.Fatalf("a closed issue counted as applied: %q %q", a, s)
	}
	b.ok("applied", "add", "--issue", "7", "--stage", "staging")
	snap = snapshotOf(t, b, g)
	if a, s := upLineOf(t, snap, "60"), upLineOf(t, snap, "61"); !strings.Contains(a, "#7 apply") || strings.Contains(s, "#7") {
		t.Fatalf("after staging: prod %q, staging %q", a, s)
	}
	b.ok("applied", "add", "--issue", "7", "--stage", "prod")
	if a := upLineOf(t, snapshotOf(t, b, g), "60"); strings.Contains(a, "#7") {
		t.Fatalf("after prod: %q", a)
	}
}

func TestAppliedAddRecordsTimeAndSourceAndRefusesAMissingStage(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	file := filepath.Join(filepath.Dir(b.path), "o_r.applied.jsonl")
	for why, args := range map[string][]string{
		"--stage is staging or prod":                   {"--issue", "7"},
		`--stage is staging or prod, not "production"`: {"--issue", "7", "--stage", "production"},
		"needs --issue":                                {"--stage", "prod"},
		"flag provided but not defined":                {"--nope"},
		`unexpected "prod"`:                            {"--issue", "7", "prod"},
	} {
		if err := b.run(append([]string{"applied", "add"}, args...)...); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("%q: err = %v, want %q", args, err, why)
		}
	}
	for why, args := range map[string][]string{
		"usage:":                   {"applied", "drop"},
		"needs --decisions <file>": {"applied", "add", "--issue", "7", "--stage", "prod", "--repo", "o/r", "--decisions", ""},
	} {
		if _, err := b.c.Run(context.Background(), args); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("%q: err = %v, want %q", args, err, why)
		}
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("a refused record wrote the file: %v", err)
	}
	b.ok("applied", "add", "--issue", "7", "--stage", "prod")
	var wg sync.WaitGroup
	for range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := b.run("applied", "add", "--issue", "8", "--stage", "staging")
			if err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	got, _ := os.ReadFile(file)
	lines := strings.Split(strings.TrimSuffix(string(got), "\n"), "\n")
	if want := `{"issue":7,"stage":"prod","time":"2026-12-22T12:00:00Z","source":"by hand"}`; len(lines) != 41 || lines[0] != want {
		t.Fatalf("%d records, first %q, want 41 and %q", len(lines), lines[0], want)
	}
}

// The record is written by the wizard's own writer, run in node.
func TestAWizardsRecordClearsTheWait(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	b := newBoard(t, cmdHerdr{})
	b.ok("upcoming", "add", "--issue", "60", "--what", "item", "--after", "7:apply")
	module, err := filepath.Abs("../../../extensions/wizard/applied.ts")
	if err != nil {
		t.Fatal(err)
	}
	script := `const [module, dir] = process.argv.slice(1); (await import(module)).record(dir, "o/r", [{ issue: 7, stage: "prod" }], "rotate-keys")`
	out, err := exec.Command(node, "--experimental-strip-types", "--input-type=module", "-e", script, module, filepath.Dir(b.path)).CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if a := upLineOf(t, snapshotOf(t, b, newWaitsGH()), "60"); strings.Contains(a, "#7") {
		t.Fatalf("the wait stays: %q", a)
	}
}

func TestHerrNilssonIsMailedOnceWhenAnItemIsFree(t *testing.T) {
	m, _, h, now := watchModel(t)
	b := newBoard(t, cmdHerdr{})
	b.ok("upcoming", "add", "--issue", "60", "--short", "Stripe keys", "--what", "item", "--after", "7:merge", "--after", "8:apply")
	b.ok("upcoming", "add", "--issue", "61", "--what", "item", "--after", "7:merge", "--gate", "your window")
	b.ok("upcoming", "add", "--issue", "62", "--what", "item", "--after", "7:merge", "--waits-for", "the registrar")
	g := newWaitsGH("7")
	free := func() (out []string) {
		for _, s := range mails(h) {
			if strings.Contains(s, "free:") {
				out = append(out, s)
			}
		}
		return out
	}
	board := func(m *Model) {
		m.c, m.ov.decisions = gh.New(g, "o/r"), b.path
		m.ovFiles(true)
	}
	round := func(m *Model) {
		*now = now.Add(20 * time.Minute)
		m.ovFiles(false)
		drive(t, m, m.watchCmd())
	}
	load := func(m *Model) { drive(t, m, m.ovLoad(false, true)) }

	board(m)
	load(m)
	round(m)
	if got := free(); len(got) != 1 || !strings.Contains(got[0], "#62") {
		t.Fatalf("with a wait left or a gate, only #62 is free: %q", got)
	}
	b.ok("applied", "add", "--issue", "8", "--stage", "prod")
	round(m)
	round(m)
	want := []string{
		`from tingfinn: free: upcoming #60 Stripe keys waits for nothing more (#7 merge, #8 apply over)`,
		`from tingfinn: free: upcoming #62 item waits for nothing more (#7 merge over); its waits_for said "the registrar"`,
	}
	got := free()
	slices.Sort(got)
	// #62's mail went out before #8 was applied; #61 has a gate
	if !slices.Equal(got, want) {
		t.Fatalf("mails = %q, want %q once each", got, want)
	}

	// A restarted board, with GitHub not read yet, then down, then back.
	again, _, _, _ := watchModel(t)
	again.herdr, again.now = m.herdr, m.now
	board(again)
	round(again)
	g.down = true
	load(again)
	round(again)
	g.down = false
	load(again)
	round(again)
	if got := free(); len(got) != 2 {
		t.Fatalf("mailed again after a restart: %q", got)
	}
}

func TestAnUnreadableAppliedFileIsSaidAndOtherWaitsStay(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	b := newBoard(t, cmdHerdr{})
	b.ok("upcoming", "add", "--issue", "60", "--what", "item", "--after", "7:apply")
	if err := os.Mkdir(filepath.Join(filepath.Dir(b.path), "o_r.applied.jsonl"), 0o755); err != nil {
		t.Fatal(err)
	}
	m := New(gh.New(newWaitsGH(), "o/r"), "o/r", b.path, "")
	m.ovFiles(true)
	if !strings.Contains(m.status, "applied records") || len(m.ov.doc.Upcoming[0].After) != 1 {
		t.Fatalf("status %q, waits %v", m.status, m.ov.doc.Upcoming[0].After)
	}
	if done, known := m.waitDone(nilsson.After{Issue: 7, On: "release"}); done || !known {
		t.Fatalf("a wait of another kind: %v, %v", done, known)
	}
}
