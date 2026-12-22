package dash

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

func TestAWaitingItemWhoseTabDisappearsIsFlaggedOncePerDisappearance(t *testing.T) {
	decisions := filepath.Join(t.TempDir(), "o_r.decisions.json")
	const flag = `from tingfinn: not ready in Waiting on you: "Run the wizard" (tab "gone-tab"): its tab does not exist`
	tab := nilsson.Tab{ID: "w:gone", Label: "gone-tab", Status: "blocked", Agents: []string{"x"}}
	// start is a board (re)started on the same files; flags runs its watch past
	// the grace and counts the mails about the gone tab.
	var (
		m   *Model
		h   *fakeHerdr
		now *time.Time
	)
	start := func() {
		m, _, h, now = watchModel(t)
		m.ov.decisions = decisions
		m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "gone-tab", Action: "Run the wizard"}}
	}
	flags := func() (n int) {
		for range 2 {
			drive(t, m, m.watchCmd())
			*now = now.Add(3 * time.Minute)
		}
		for _, s := range mails(h) {
			if strings.HasPrefix(s, flag) {
				n++
			}
		}
		return n
	}
	present := func(yes bool) {
		m.ov.others = map[string][]nilsson.Tab{"": nil}
		if yes {
			m.ov.others[""] = []nilsson.Tab{tab}
		}
	}

	start()
	present(true)
	if n := flags(); n != 0 {
		t.Fatalf("tab there, flagged %d", n)
	}
	m.ov.others = nil // the tab list could not be read
	if n := flags(); n != 0 {
		t.Fatalf("unread tab list, flagged %d", n)
	}
	present(false)
	if n := flags(); n != 1 {
		t.Fatalf("gone, flagged %d", n)
	}
	start() // the board restarts; nothing read yet, then the same tab still gone
	if n := flags(); n != 0 {
		t.Fatalf("restart before the tab list, flagged %d", n)
	}
	present(false)
	if n := flags(); n != 0 {
		t.Fatalf("flagged again after a restart: %d", n)
	}
	present(true)
	flags()
	present(false)
	if n := flags(); n != 1 {
		t.Fatalf("a second disappearance, flagged %d", n)
	}
}

func TestAFailedGoneFlagGoesAgain(t *testing.T) {
	m, _, h, now := watchModel(t)
	m.ov.decisions = filepath.Join(t.TempDir(), "o_r.decisions.json")
	m.ov.doc.Waiting = []nilsson.Waiting{{Tab: "gone-tab", Action: "Run the wizard"}}
	m.ov.others = map[string][]nilsson.Tab{"": nil}
	count := func() (n int) {
		drive(t, m, m.watchCmd())
		for _, s := range mails(h) {
			if strings.Contains(s, "gone-tab") {
				n++
			}
		}
		return n
	}
	h.fail = "agent prompt"
	count()
	*now = now.Add(3 * time.Minute)
	if n := count(); n != 1 {
		t.Fatalf("tried %d", n)
	}
	h.fail = ""
	if n := count(); n != 2 {
		t.Fatalf("after a failed send, tried %d", n)
	}
}
