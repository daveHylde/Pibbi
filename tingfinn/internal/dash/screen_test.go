package dash

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// unsent are n messages that stand nowhere but beside the field or in No issue.
func unsent(m *Model, n int) nilsson.Messages {
	var out nilsson.Messages
	for i := range n {
		out.Items = append(out.Items, nilsson.Message{ID: i + 1, At: m.now(), Text: fmt.Sprintf("question %d?", i+1)})
	}
	return out
}

// Messages that do not fit beside the field are No issue lines, after the
// pending ones and before the finished sessions, and counted.
func TestMessagesThatDoNotFitStandUnderNoIssue(t *testing.T) {
	m := boardModel(t)
	m.ov.doc.Kids = append(m.ov.doc.Kids, nilsson.Kid{Name: "old-owner", Title: "Old work", State: "done"})
	m.ov.tabs = nil
	m.field.msgs = unsent(m, 4)
	m.w, m.h = 132, 12 // two lines beside the field
	m.ovRebuild()
	got := strings.Join(section(m.rows, "Priority board"), "\n")
	group := got[strings.Index(got, "No issue ·"):strings.Index(got, "Urgent ·")]
	at := []int{strings.Index(group, "◷"), strings.Index(group, "question 1?"), strings.Index(group, "question 2?"), strings.Index(group, "Old work")}
	if slices.Contains(at, -1) || !slices.IsSorted(at) || strings.Contains(group, "question 3?") || strings.Contains(got, "Messages") {
		t.Errorf("No issue = %v:\n%s", at, got)
	}
	n := 0
	for _, r := range m.rows[slices.IndexFunc(m.rows, func(r ovRow) bool { return strings.HasPrefix(r.key, "board-level:No issue") })+1:] {
		if strings.HasPrefix(r.key, "board-level:") {
			break
		}
		if r.sel {
			n++
		}
	}
	if !strings.HasPrefix(group, fmt.Sprintf("No issue · %d\n", n)) {
		t.Errorf("%d lines under %q", n, group)
	}
	m.ov.role = "designer"
	m.ovRebuild()
	if got := strings.Join(section(m.rows, "Priority board"), "\n"); !strings.Contains(got, "question 1?") || strings.Contains(got, "Old work") {
		t.Errorf("designer board =\n%s", got)
	}
}

// What could not be read is said directly under the board's heading.
func TestErrorsStandUnderTheBoardsHeading(t *testing.T) {
	m := boardModel(t)
	m.ov.docErr, m.ov.doc = "decisions: bad file", nil
	m.ov.boardErr, m.ov.prsErr, m.field.err = "no project", "gh: boom", "messages: bad file"
	got := section(m.ovRows(130, false), "Priority board")
	want := []string{"decisions: bad file", "board: no project", "PRs: gh: boom", "messages: bad file"}
	if len(got) < 5 || !slices.Equal(got[1:5], want) {
		t.Errorf("under the heading:\n%s", strings.Join(got, "\n"))
	}
}

// With everything on the board at once there is no heading but the cards, the
// Priority board, No issue, Next and the Priority levels, and every icon is
// visible on a narrow and a wide pane.
func TestTheScreenIsTheCardsAndThePriorityBoard(t *testing.T) {
	m := pinModel(t)
	next := "2026-01-01T00:00:00Z"
	m.ov.order = &workOrder{Order: []orderItem{{Number: 2969, Next: &next}}}
	m.ov.doc.Upcoming = []nilsson.Upcoming{{Issue: 3400, After: []nilsson.After{{Issue: 2969, On: "merge"}}}, {What: "later thing"}}
	m.ov.doc.Parked = []nilsson.Parked{{Name: "gone-long-ago", Reason: "later"}}
	m.ov.triage = []gh.TriageIssue{triaged(9, "Untriaged thing with a title that is far too long for a narrow pane, and then some")}
	m.field.msgs = unsent(m, 14)
	for _, w := range []int{60, 130, 200} {
		m.Update(tea.WindowSizeMsg{Width: w, Height: 40})
		m.ovRebuild()
		var all []string
		for _, r := range m.rows {
			for _, l := range r.lines {
				if ansi.StringWidth(l) > w-2 {
					t.Errorf("%d: too wide: %q", w, ansi.Strip(l))
				}
				all = append(all, ansi.Strip(l))
			}
			if r.head && !strings.HasPrefix(ansi.Strip(r.lines[0]), "Priority board") {
				t.Errorf("%d: heading %q", w, ansi.Strip(r.lines[0]))
			}
			if name, ok := strings.CutPrefix(r.key, "board-level:"); ok {
				level, _, _ := strings.Cut(name, " · ")
				if !slices.Contains([]string{"No issue", "Next", "Urgent", "High", "Medium", "Low", "No priority"}, level) {
					t.Errorf("%d: heading %q", w, name)
				}
			}
		}
		got := strings.Join(all, "\n")
		for _, icon := range []string{"▶", "!", "↻", "⊘", "◷", "◇", "⏸"} {
			if !strings.Contains(got, icon) {
				t.Errorf("%d: no %s:\n%s", w, icon, got)
			}
		}
		for _, gone := range []string{"Needs triage", "Parked ·", "Messages", "Waiting on you", "Incidents", "Rollout ·", "Off board"} {
			if strings.Contains(got, gone) {
				t.Errorf("%d: %q is left:\n%s", w, gone, got)
			}
		}
	}
}
