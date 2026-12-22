package dash

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// A restart of the board is asked for in pibbi/quit/<pid>.json, as of a pi
// session (restart-board.sh writes it): the board takes it (removing it, so a
// withdrawn request cannot be taken), lets the merge train and the dispatcher
// end their round, answers in <pid>.answer.json and, when nothing would be
// lost, quits.

// stateDir is the state directory Pibbi's processes share.
func stateDir() string {
	base := os.Getenv("XDG_STATE_HOME")
	if base == "" {
		home, _ := os.UserHomeDir()
		base = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(base, "pibbi")
}

// quitRequest is the request; By is the process that asks and will start the
// board again, Expires (epoch ms) when it stops waiting.
type quitRequest struct {
	ID      string `json:"id"`
	PID     int    `json:"pid"`
	By      int    `json:"by"`
	Expires int64  `json:"expires"`
}

// restartHeld is why quitting now would lose something; "" = nothing would.
func (m *Model) restartHeld() string {
	switch {
	case m.field.input.Value() != "":
		return "unsent text in the board's input field"
	case m.modal != nil:
		return "a dialog is open on the board"
	case m.busy > 0:
		return "an action is still running on the board"
	}
	return ""
}

func answerQuit(id string, reason string) {
	b, err := json.Marshal(struct {
		ID     string `json:"id"`
		OK     bool   `json:"ok"`
		Reason string `json:"reason,omitempty"`
	}{id, reason == "", reason})
	file := filepath.Join(stateDir(), "quit", strconv.Itoa(os.Getpid())+".answer.json")
	if err == nil {
		err = os.WriteFile(file+".tmp", b, 0o600)
	}
	if err == nil {
		_ = os.Rename(file+".tmp", file) // unwritable: the command times out and says so
	}
}

// restartCmd takes a request to quit for a restart, if one is there.
func (m *Model) restartCmd() tea.Cmd {
	if m.restarting {
		return nil
	}
	request := filepath.Join(stateDir(), "quit", strconv.Itoa(os.Getpid())+".json")
	b, err := os.ReadFile(request)
	if err != nil || os.Remove(request) != nil {
		return nil
	}
	var asked quitRequest
	until := func() time.Time { return time.UnixMilli(asked.Expires) }
	if json.Unmarshal(b, &asked) != nil || asked.PID != os.Getpid() || !m.now().Before(until()) {
		return nil
	}
	if why := m.restartHeld(); why != "" {
		answerQuit(asked.ID, why)
		return nil
	}
	m.restarting = true
	m.setStatus("restart asked: the merge train and the dispatcher end their round first", false)
	stop, wait := m.StopRounds, until().Sub(m.now())
	return func() tea.Msg {
		cx, cancel := context.WithTimeout(context.Background(), wait)
		defer cancel()
		var err error
		if stop != nil {
			err = stop(cx)
		}
		return applyMsg(func(m *Model) tea.Cmd { return m.restartNow(asked, err) })
	}
}

// restartNow answers once the rounds ended (or did not, err) and quits, unless
// something would now be lost or nobody is left to start the board again.
func (m *Model) restartNow(asked quitRequest, err error) tea.Cmd {
	m.restarting = false
	why := m.restartHeld()
	switch {
	case err != nil:
		why = err.Error()
	case syscall.Kill(asked.By, 0) != nil:
		why = "the command that asked is gone"
	}
	answerQuit(asked.ID, why)
	if why == "" {
		return tea.Quit
	}
	if m.ResumeRounds != nil {
		m.ResumeRounds()
	}
	m.setStatus("not restarted: "+why, false)
	return nil
}
