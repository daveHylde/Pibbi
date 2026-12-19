package dash

import (
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// snapshotWidth is wide enough that a snapshot line is never cut.
const snapshotWidth = 400

// Snapshot loads the board once, files, herdr and GitHub, and returns it as
// plain Markdown, without colour, selection or scrolling: the screen's sections,
// with the capacity and merge mode lines, each kid's state and next step and
// the merge train section where the screen has its dashboard and short tab
// lines. lille-gubben reads it for the overview.
func (m *Model) Snapshot() string {
	m.ov.trainPath = nilsson.TrainPath(m.repo)
	m.ovFiles(true)
	runSync(m, m.ovLoad(true, true))
	title := "# tingfinn · " + m.repo
	if m.ov.path != "" {
		title += " · " + m.nilssonAgent()
	}
	out := []string{title}
	for _, r := range m.ovRows(snapshotWidth, true) {
		switch {
		case r.head:
			out = append(out, "", "## "+ansi.Strip(r.lines[0]))
		case strings.HasPrefix(r.key, "gap:"):
		default:
			for _, l := range r.lines {
				out = append(out, strings.TrimRight(ansi.Strip(l), " "))
			}
		}
	}
	return strings.Join(out, "\n") + "\n"
}

// runSync runs cmd and what it returns to completion on this goroutine,
// applying each load's result to m.
func runSync(m *Model, cmd tea.Cmd) {
	if cmd == nil {
		return
	}
	switch msg := cmd().(type) {
	case tea.BatchMsg:
		for _, c := range msg {
			runSync(m, c)
		}
	case applyMsg:
		runSync(m, msg(m))
	}
}
