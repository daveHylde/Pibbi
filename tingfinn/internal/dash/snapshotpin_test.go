package dash

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// pinModel has everything that is a ! or ↻ on the screen.
func pinModel(t *testing.T) *Model {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	m, _ := boardWaitTest(t, 160)
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	m.now = func() time.Time { return at }
	m.loadWatch()
	m.watch.problems["a"] = &problem{Since: at, Text: "stopped spec3317-owner", Told: incidentAfter}
	m.watch.noLogs = map[string]string{"Remote": "ssh refused"}
	session(t, "1", "spec3317-owner", "old", "", `["a subagent runs"]`)
	session(t, "2", "grill-search", "old", "", `[]`)
	writeState(t, "rollout.json", `{"version":"abcdef012345","phase":"failed","error":"grill-search: it did not come back","sessions":{"grill-search":{"pane":"w1:2","status":"failed","error":"it did not come back"}}}`)
	m.ov.rollout = loadRollout()
	return m
}

func snapshotText(m *Model) string {
	var b strings.Builder
	for _, r := range m.ovRows(130, true) {
		for _, l := range r.lines {
			b.WriteString(strings.TrimRight(l, " ") + "\n")
		}
	}
	return b.String()
}

func TestSnapshotHasItsSectionsAndNoMarks(t *testing.T) {
	got := snapshotText(pinModel(t))
	if p := os.Getenv("PIN_OUT"); p != "" {
		if err := os.WriteFile(p, []byte(got), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile("testdata/snapshot-marks.txt")
	if err != nil {
		t.Fatal(err)
	}
	if got != string(want) {
		t.Errorf("snapshot =\n%s\nwant\n%s", got, want)
	}
}

// The screen's place icons leave the snapshot alone: it keeps its – and what
// each line waits on.
func TestSnapshotKeepsItsPlaces(t *testing.T) {
	m := pendingModel(t, 160)
	got := snapshotText(m)
	want, err := os.ReadFile("testdata/snapshot-places.txt")
	if err != nil {
		t.Fatal(err)
	}
	if got != string(want) {
		t.Errorf("snapshot =\n%s\nwant\n%s", got, want)
	}
}

// The sections that left the screen stay in the snapshot: Parked, and Needs
// triage without the issues a kid holds.
func TestSnapshotKeepsParkedAndTriage(t *testing.T) {
	m := pinModel(t)
	m.ov.doc.Parked = []nilsson.Parked{{Name: "spec3317-owner", Reason: "waits for Monday"}, {Name: "gone-long-ago", Machine: "laptop", Reason: "after the release"}}
	m.ov.triage = []gh.TriageIssue{{Number: 9, Title: "Untriaged thing"}, {Number: 3317, Title: "held by a kid"}}
	got := snapshotText(m)
	if p := os.Getenv("PIN_OUT"); p != "" {
		if err := os.WriteFile(p, []byte(got), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile("testdata/snapshot-sections.txt")
	if err != nil {
		t.Fatal(err)
	}
	if got != string(want) {
		t.Errorf("snapshot =\n%s\nwant\n%s", got, want)
	}
}
