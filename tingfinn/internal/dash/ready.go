package dash

import (
	"slices"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
)

// A ready item's line is on yellow, a stronger one when selected. The colours
// are fixed, with the 16-colour one named: the automatic downgrade would lose
// the difference between the yellows.
var (
	readyBg  = lipgloss.CompleteColor{TrueColor: "#fff3a6", ANSI256: "229", ANSI: "11"}
	pickedBg = lipgloss.CompleteColor{TrueColor: "#ffb000", ANSI256: "214", ANSI: "3"}
	readyInk = lipgloss.CompleteColor{TrueColor: "#111111", ANSI256: "233", ANSI: "0"}
	// readyUrgency is the ▶'s colour there by urgency; none set is readyInk.
	readyUrgency = map[string]lipgloss.CompleteColor{
		"red":    {TrueColor: "#990000", ANSI256: "88", ANSI: "1"},
		"yellow": {TrueColor: "#663d00", ANSI256: "58", ANSI: "5"},
		"grey":   {TrueColor: "#555555", ANSI256: "240", ANSI: "4"},
	}
)

// readyLine draws l, a line of the ready item r, on yellow across w cells. Each
// part has the background itself: the reset ending one would end a background
// around the line.
func readyLine(r ovRow, l string, w int, selected bool) string {
	st := lipgloss.NewStyle().Background(readyBg).Foreground(readyInk)
	if selected {
		st = st.Background(pickedBg).Bold(true)
	}
	p := ansi.Truncate(ansi.Strip(l), w, "…")
	p += strings.Repeat(" ", max(0, w-ansi.StringWidth(p)))
	rest, ok := strings.CutPrefix(p, r.mark.mark+r.bad)
	if !ok {
		return st.Render(p)
	}
	mark := st
	name, _, _ := urgency(*r.wait)
	if c, ok := readyUrgency[name]; ok {
		mark = st.Foreground(c)
	}
	s := mark.Render(r.mark.mark)
	if r.bad != "" {
		s += st.Render(strings.TrimSuffix(r.bad, "!")) + st.Foreground(readyUrgency["red"]).Render("!")
	}
	return s + st.Render(rest)
}

// nextReady selects the next ready item's line down the screen, and round. An
// item shown twice is visited at its first line only.
func (m *Model) nextReady() {
	var at []int
	seen := map[int]bool{}
	for i, r := range m.rows {
		if r.rank > 0 && !seen[r.rank] {
			seen[r.rank] = true
			at = append(at, i)
		}
	}
	if len(at) == 0 {
		m.setStatus("nothing waits on you", false)
		return
	}
	// -1 when none is below the cursor: round to the first.
	m.cur = at[max(0, slices.IndexFunc(at, func(i int) bool { return i > m.cur }))]
}
