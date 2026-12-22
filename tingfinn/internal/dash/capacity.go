package dash

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// Capacity runs herr-nilsson's capacity.sh: its one line, and whether its
// verdict is hold (exit 1). Any other failure is an error.
func Capacity(ctx context.Context, script string) (line string, hold bool, err error) {
	var out bytes.Buffer
	cmd := exec.CommandContext(ctx, script)
	cmd.Stdout = &out
	err = cmd.Run()
	var ee *exec.ExitError
	if errors.As(err, &ee) && ee.ExitCode() == 1 {
		hold, err = true, nil
	}
	return strings.TrimSpace(out.String()), hold, err
}

// capacityLoad refreshes the capacity line when --capacity names the script.
func (m *Model) capacityLoad() tea.Cmd {
	if m.CapacityScript == "" || m.ov.busyCap {
		return nil
	}
	m.ov.busyCap = true
	run, script := m.capacity, m.CapacityScript
	return func() tea.Msg {
		cx, cancel := ctx()
		defer cancel()
		line, hold, err := run(cx, script)
		return applyMsg(func(m *Model) tea.Cmd {
			m.ov.busyCap = false
			m.ov.capLine, m.ov.capHold, m.ov.capErr = line, hold, ""
			if err != nil {
				m.ov.capErr = oneLine("capacity: " + err.Error())
			}
			m.ovRebuild()
			return nil
		})
	}
}

// capacityRows puts the capacity line at the top of the snapshot, red on hold.
// The screen does not show it; the digest reads it too.
func (m *Model) capacityRows(b *ovBuilder) {
	switch {
	case m.CapacityScript == "":
	case m.ov.capErr != "":
		b.line("capacity", m.ov.capErr, errSt)
	case m.ov.capLine == "":
		b.line("capacity", "capacity: checking…", dim)
	case m.ov.capHold:
		b.line("capacity", "capacity: "+m.ov.capLine, errSt)
	default:
		b.line("capacity", "capacity: "+m.ov.capLine, dim)
	}
}
