package dash

import (
	"strings"
	"testing"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
)

// priorityText is the screen's Priority board at 130 columns.
func priorityText(m *Model) string {
	return strings.Join(section(m.ovRows(130, false), "Priority board"), "\n")
}

// onlyLine is the board's only line with #n.
func onlyLine(t *testing.T, got string, n string) string {
	t.Helper()
	var out []string
	for _, l := range strings.Split(got, "\n") {
		if strings.Contains(l, n+" ") {
			out = append(out, l)
		}
	}
	if len(out) != 1 {
		t.Fatalf("%s has %d lines, want one:\n%s", n, len(out), got)
	}
	return out[0]
}

func triaged(n int, title string, labels ...string) gh.TriageIssue {
	x := gh.TriageIssue{Number: n, Title: title}
	for _, l := range labels {
		x.Labels = append(x.Labels, gh.Label{Name: l})
	}
	return x
}

// Every issue that needs triage has a line with ◇: under its Priority when on
// the project, in its parent's i when a spec's ticket, else under No priority
// after the others.
func TestTheBoardMarksWhatNeedsTriage(t *testing.T) {
	m := boardModel(t)
	m.ov.triage = []gh.TriageIssue{
		triaged(9, "Untriaged thing"),
		triaged(3068, "Sops key"),
		triaged(3999, "Untouched sub"),
		triaged(3097, "Fresh rw keys"),
	}
	got := priorityText(m)
	for _, n := range []string{"#9", "#3068", "#3097"} {
		if l := onlyLine(t, got, n); !strings.Contains(l, "◇") {
			t.Errorf("%s lacks ◇: %q", n, l)
		}
	}
	if strings.Contains(got, "#3999") || strings.Contains(got, "Needs triage") {
		t.Errorf("a spec's ticket has its own line, or the section is left:\n%s", got)
	}
	medium, none, last := strings.Index(got, "Medium ·"), strings.Index(got, "No priority ·"), strings.Index(got, "#9 ")
	if i := strings.Index(got, "#3068"); i < medium || i > none {
		t.Errorf("#3068 is not under its Priority:\n%s", got)
	}
	if last < none || last < strings.Index(got, "#4200") {
		t.Errorf("#9 is not under No priority after the others:\n%s", got)
	}
	if s := iText(t, m, 2481); !strings.Contains(s, "needs triage") || !strings.Contains(s, "#3999 Untouched sub") {
		t.Errorf("i of the spec lacks its ticket's triage: %s", s)
	}
	if s := iText(t, m, 9); !strings.Contains(s, "◇ needs triage") {
		t.Errorf("i does not say what ◇ means: %s", s)
	}
}

// A place number in the order wins over ◇; the issue stands once.
func TestAPlaceWinsOverTriage(t *testing.T) {
	m := boardModel(t)
	m.ov.order = &workOrder{Order: []orderItem{{Number: 9, Title: "Untriaged thing"}, {Number: 3068}}}
	m.ov.triage = []gh.TriageIssue{triaged(9, "Untriaged thing"), triaged(3068, "Sops key")}
	got := priorityText(m)
	for _, n := range []string{"#9", "#3068"} {
		if l := onlyLine(t, got, n); strings.Contains(l, "◇") {
			t.Errorf("%s has ◇ beside its number: %q", n, l)
		}
	}
}

// GitHub is asked for 100: with that many the last line says there may be more.
func TestTheBoardSaysWhenTriageMayHaveMore(t *testing.T) {
	m := boardModel(t)
	for n := range 100 {
		m.ov.triage = append(m.ov.triage, triaged(6000+n, "new"))
	}
	got := strings.Split(priorityText(m), "\n")
	if l := got[len(got)-1]; !strings.Contains(l, "may be more") {
		t.Errorf("last line = %q", l)
	}
	m.ov.triage = m.ov.triage[:99]
	if strings.Contains(priorityText(m), "may be more") {
		t.Error("99 issues may have more")
	}
}

// The designer sees those labelled design, and one that waits on him whatever
// its labels.
func TestTriageInTheDesignerRole(t *testing.T) {
	m := boardModel(t)
	m.ov.role = "designer"
	m.ov.triage = []gh.TriageIssue{triaged(9, "Untriaged thing"), triaged(10, "Pick colours", "Design"), triaged(3068, "Sops key")}
	got := priorityText(m)
	if l := onlyLine(t, got, "#10"); !strings.Contains(l, "◇") {
		t.Errorf("design issue lacks ◇: %q", l)
	}
	if strings.Contains(got, "#9 ") || strings.Contains(got, "#3068") {
		t.Errorf("designer sees an issue not labelled design:\n%s", got)
	}
}

// Issues that need triage show also when the project is not read.
func TestTriageShowsWithoutTheProject(t *testing.T) {
	m := boardModel(t)
	m.ov.board, m.ov.boardErr = nil, "no project linked"
	m.ov.triage = []gh.TriageIssue{triaged(9, "Untriaged thing")}
	if got := priorityText(m); !strings.Contains(onlyLine(t, got, "#9"), "◇") {
		t.Errorf("no ◇:\n%s", got)
	}
	m.ov.boardErr = ""
	if got := priorityText(m); !strings.Contains(got, "loading…") || !strings.Contains(got, "#9 ") {
		t.Errorf("loading board =\n%s", got)
	}
}

// A ticket not on the project comes from its parent without labels: the triage
// list's are its own too, so the designer sees a new design ticket.
func TestTriageLabelsOfATicketOffTheProject(t *testing.T) {
	m := boardModel(t)
	m.ov.role = "designer"
	m.ov.board = append(m.ov.board,
		forge.Issue{Number: 8000, Title: "Plain spec", Open: true, Subs: []int{8001}, Total: 1},
		forge.Issue{Number: 8001, Title: "New look", Open: true, Parent: 8000, OffBoard: true})
	m.ov.triage = []gh.TriageIssue{triaged(8001, "New look", "design", "needs-triage")}
	if l := onlyLine(t, priorityText(m), "#8001"); !strings.Contains(l, "◇") {
		t.Errorf("design ticket lacks ◇: %q", l)
	}
	if got := m.ov.board[len(m.ov.board)-1].Labels; len(got) != 0 {
		t.Errorf("the model's board was changed: %v", got)
	}
}
