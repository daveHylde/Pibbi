package dash

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

// A recorded or typed tab name is the tab's herdr id, its label or the name of
// an agent in it, wherever one is matched.

func TestASessionsTabIsFoundByWhatWasRecorded(t *testing.T) {
	tab := nilsson.Tab{ID: "w:t2", Label: "renamed", Agents: []string{"pi-7"}}
	for _, rec := range []string{"w:t2", "Renamed", "PI-7"} {
		if k, ok := kidFor([]nilsson.Kid{{Name: "kid-a", Tab: rec}}, "", tab); !ok || k.Name != "kid-a" {
			t.Errorf("recorded %q: %+v %v", rec, k, ok)
		}
	}
	kids := []nilsson.Kid{{Name: "by-agent", Tab: "pi-7"}, {Name: "by-label", Tab: "renamed"}, {Name: "by-id", Tab: "w:t2"}}
	for _, want := range []string{"by-id", "by-label", "by-agent"} {
		if k, _ := kidFor(kids, "", tab); k.Name != want {
			t.Errorf("got %q, want %q", k.Name, want)
		}
		kids = kids[:len(kids)-1]
	}
	if _, ok := kidFor([]nilsson.Kid{{Name: "kid-a", Tab: "w:t2", Machine: "Remote"}}, "", tab); ok {
		t.Error("another machine's id names this machine's tab")
	}
}

// grill is a session with no issue or PR, in tab w:g.
func grill(o *org) sessions.Session {
	s := worker("done", o.now)
	s.Name, s.Tab, s.TabID, s.Kid, s.Branch = "grill", "grill search", "w:g", nil, ""
	s.Log.Decide, s.Log.DecideAt = "decide: A or B?", o.now
	return s
}

func TestTheWatchFindsASessionByItsTabsHerdrID(t *testing.T) {
	for name, set := range map[string]func(d *nilsson.Doc){
		"on Waiting on you": func(d *nilsson.Doc) { d.Waiting = []nilsson.Waiting{{Tab: "w:g", What: "A or B?"}} },
		"marked the user's": func(d *nilsson.Doc) { d.Yours = []string{"w:g"} },
	} {
		t.Run(name, func(t *testing.T) {
			o := newOrg(t)
			o.round.Sessions = []sessions.Session{grill(o)}
			set(o.m.ov.doc)
			o.quiet(30*time.Minute, "the user has it")
		})
	}
}

func TestATabMarkedTheUsersByHerdrIDIsOwned(t *testing.T) {
	m, _, _, _ := watchModel(t)
	m.ov.doc = &nilsson.Doc{Repo: "o/r", Yours: []string{"w:t9"}}
	m.ov.tabs = map[string][]nilsson.Tab{"": {{ID: "w:t9", Pos: 9, Label: "notes"}}}
	if l := actFor(m, "notes"); l.own != ownOK || l.stale != "" {
		t.Errorf("own = %v, stale %q", l.own, l.stale)
	}
}

func TestAWaitingItemsIssueIsItsSessionsRecordedByHerdrID(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.ok("waiting", "add", "--tab", "ask", "--action", "Answer")
	boardFiles(t, filepath.Dir(b.path), "", `{"version":1,"kids":[{"name":"kid-a","issue":5,"tab":"w:ask","state":"working"}]}`)
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	m := New(gh.New(newWaitsGH(), "o/r"), "o/r", b.path, filepath.Join(filepath.Dir(b.path), "o_r.sessions.json"))
	m.herdr = b.c.Herdr
	if got := strings.Join(sectionOf(m.Snapshot(), "Waiting on you"), "\n"); !strings.Contains(got, "task #5") {
		t.Fatalf("no issue:\n%s", got)
	}
}

func TestBoardCommandsTakeATypedHerdrID(t *testing.T) {
	for name, tc := range map[string]struct{ recorded, typed string }{
		"an id for a recorded label": {"ask", "w:ask"},
		"a label for a recorded id":  {"w:ask", "ask"},
	} {
		t.Run(name, func(t *testing.T) {
			b := newBoard(t, cmdHerdr{})
			b.ok("waiting", "add", "--tab", tc.recorded, "--action", "Answer")
			if err := b.run("waiting", "add", "--tab", tc.typed, "--action", "Answer"); err == nil || !strings.Contains(err.Error(), "already on") {
				t.Fatalf("added twice: %v", err)
			}
			b.ok("waiting", "move", "--tab", tc.typed, "--urgency", "red")
			b.ok("waiting", "done", "--tab", tc.typed)
			b.ok("yours", "add", "--label", tc.recorded)
			b.ok("yours", "drop", "--label", tc.typed)
		})
	}
	t.Run("with herdr down, the text alone", func(t *testing.T) {
		b := newBoard(t, cmdHerdr{fail: "agent list"})
		b.ok("yours", "add", "--label", "ask")
		if err := b.run("yours", "drop", "--label", "w:ask"); err == nil {
			t.Fatal("dropped by an id herdr could not resolve")
		}
		b.ok("yours", "drop", "--label", "ASK")
	})
}

func TestCloseRefusesEveryOpenPROfTheRow(t *testing.T) {
	const kid = `{"name":"kid-a","issue":5,"tab":"kid-a","pr":12,"state":"working"}`
	open := func(n, branch, more string) string {
		return `{"number":` + n + `,"title":"t","headRefName":"` + branch + `"` + more + `}`
	}
	closes := func(n string) string { return `,"closingIssuesReferences":{"nodes":[{"number":` + n + `}]}` }
	for name, tc := range map[string]struct {
		kid, label, prs, owners string
	}{
		"of its session's issue":  {kid: kid, prs: open("13", "fix/5-rest", closes("5"))},
		"of its label's ticket":   {kid: kid, label: "#6 more", prs: open("13", "x", closes("6"))},
		"on its session's branch": {kid: `{"name":"kid-a","issue":5,"tab":"kid-a","pr":12,"branch":"wip"}`, prs: open("13", "wip", "")},
		"its session owns":        {kid: kid, prs: open("13", "x", ""), owners: `,"owners":{"13":"kid-a"}`},
	} {
		for _, args := range [][]string{{"--pr", "12"}, {"--issue", "5"}} {
			t.Run(name+" "+args[0], func(t *testing.T) {
				c := newCloseTest(t)
				c.t = t
				c.g.item = `{"prState":"MERGED"}`
				if args[0] == "--issue" {
					c.g.item = issueClosed
				}
				c.g.prs = tc.prs
				decisions := `{"version":1}`
				boardFiles(t, filepath.Dir(c.path), decisions, `{"version":1,"kids":[`+tc.kid+`]`+tc.owners+`}`)
				if tc.label != "" {
					c.h.tabs = []string{"herr-nilsson-r", tc.label}
					boardFiles(t, filepath.Dir(c.path), decisions, `{"version":1,"kids":[`+strings.Replace(tc.kid, `"tab":"kid-a"`, `"tab":"`+tc.label+`"`, 1)+`]}`)
				}
				c.keeps("PR #13 is still open", args...)
			})
		}
	}
}

func TestCloseFindsATabRecordedByHerdrID(t *testing.T) {
	c := newCloseTest(t)
	c.files(`{"version":1}`, `{"name":"kid-a","issue":5,"tab":"w:kid-a","state":"working"}`)
	c.closes()
	c = newCloseTest(t)
	c.files(`{"version":1,"yours":["w:kid-a"]}`, `{"name":"kid-a","issue":5,"tab":"kid-a"}`)
	c.keeps("the user's own")
}
