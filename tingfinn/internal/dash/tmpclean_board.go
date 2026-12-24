package dash

// The board's run of tmp-clean when the temp directory is nearly full, none
// while deleting is off.

import (
	"os/exec"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// cleanEvery is the least time between two runs the board starts.
const cleanEvery = 10 * time.Minute

// cleanTmpCmd starts a run when the temp directory, pct percent full, calls for
// one.
func (m *Model) cleanTmpCmd(pct int) tea.Cmd {
	now := m.now()
	if m.CleanTmp == nil || pct < tmpWarn || !m.cleanedAt.IsZero() && now.Sub(m.cleanedAt) < cleanEvery || !cleanOn() {
		return nil
	}
	m.cleanedAt = now
	start := m.CleanTmp
	return func() tea.Msg {
		if err := start(); err != nil {
			return Notice("tmp-clean could not be started: " + oneLine(err.Error()))
		}
		return nil
	}
}

// StartTmpClean starts `tmp-clean` of the tingfinn binary bin as a process of
// its own and does not wait for it; what it removed is in its log.
func StartTmpClean(bin string) func() error {
	return func() error {
		cmd := exec.Command(bin, "tmp-clean")
		if err := cmd.Start(); err != nil {
			return err
		}
		go func() { _ = cmd.Wait() }()
		return nil
	}
}
