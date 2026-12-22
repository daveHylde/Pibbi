package dash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

// The fixes code makes itself, before herr-nilsson hears of a problem. Each is
// recorded in the watch file before it is carried out, so a restarted board
// does not make it twice.

const (
	// resetMargin is how long after a usage limit's reset the session is told.
	resetMargin = 2 * time.Minute
	// resumeWait is how long a session has to go on after that before
	// herr-nilsson hears of it.
	resumeWait = 5 * time.Minute

	resumeMessage = "from tingfinn: usage limit reset, continue" // named in the core rules (extensions/core-rules.ts)
	askMessage    = "from tingfinn: idle %d min with PR #%d open (%s): take its next step, or mail %s what it waits for"
)

// try is a fix: when it was made and why it could not be.
type try struct {
	At     time.Time `json:"at"`
	Failed string    `json:"failed,omitempty"`
}

// said is what was tried, for herr-nilsson: did it, or could not do it.
func (t try) said(did, could string) string {
	if t.Failed != "" {
		return fmt.Sprintf("; could not %s at %s: %s", could, clockTime(t.At), t.Failed)
	}
	return fmt.Sprintf("; %s at %s", did, clockTime(t.At))
}

func clockTime(t time.Time) string { return t.Local().Format("15:04") }

// limitWait is a session's usage limit: the error it came as, its reset, and when
// the session was told to continue (At zero: not yet).
type limitWait struct {
	ErrorAt time.Time `json:"error_at"`
	Reset   time.Time `json:"reset"`
	try
}

func (l limitWait) said() string {
	return l.try.said("told it to continue after the reset", "tell it to continue")
}

// asked is what a session's work looked like when it was asked for its next step.
type asked struct {
	Head string `json:"head,omitempty"`
	PR   string `json:"pr,omitempty"` // prMark
	try
}

// orgs reports whether s is a session of the board that code may write to: not
// the user's own, a grill or a wizard.
func orgs(s sessions.Session) bool {
	return s.Kid != nil && s.Kid.Role != "spec" && !isWizardTab(s.Tab) && !strings.HasPrefix(strings.ToLower(s.Name), "grill-")
}

// awaitReset handles s, stopped on an error: on a usage limit with a known reset
// nothing is raised until it reset and s, told once to continue, has had time to.
// One session is told a round, and none while a pause stands. held: herr-nilsson
// is not told now; else tried is what code did.
func (m *Model) awaitReset(r *round, s sessions.Session, o *watched, paused bool, cmds *[]tea.Cmd) (held bool, tried string) {
	limit, short, reset := sessions.Limit(s.Log.Error, s.Log.ErrorAt)
	if !limit {
		return false, ""
	}
	l := o.Limit
	if l == nil || !l.ErrorAt.Equal(s.Log.ErrorAt) {
		if reset.IsZero() && short {
			reset = windowReset(s.Log.ErrorAt)
		}
		if reset.IsZero() {
			return false, "" // no guess
		}
		if l != nil && !l.At.IsZero() && !reset.After(l.Reset) {
			return false, l.said() + ", it stopped on the limit again"
		}
		l = &limitWait{ErrorAt: s.Log.ErrorAt, Reset: reset}
		o.Limit = l
	}
	switch {
	case !l.At.IsZero():
		if l.Failed == "" && r.now.Sub(l.At) < resumeWait {
			return true, ""
		}
		return false, l.said()
	case paused || r.now.Before(l.Reset.Add(resetMargin)) || r.now.Sub(r.w.lastResume()) < watchEvery:
		return true, ""
	}
	l.At = r.now
	*cmds = append(*cmds, m.sendFix(s, resumeMessage, &l.try))
	return true, ""
}

// lastResume is when a session was last told to continue: many stop at one
// limit and are resumed one a round.
func (w *watch) lastResume() (last time.Time) {
	for _, o := range w.sessions {
		if o.Limit != nil && o.Limit.At.After(last) {
			last = o.Limit.At
		}
	}
	return last
}

// askNext asks s, idle with an open PR, for its next step, once while its
// branch and PR (mark) stay as they are. asked: herr-nilsson is not told now;
// else tried is what code did.
func (m *Model) askNext(r *round, s sessions.Session, o *watched, mark, text string, cmds *[]tea.Cmd) (held bool, tried string) {
	a := o.Asked
	if a == nil || a.Head != s.Head || a.PR != mark {
		o.Asked = &asked{Head: s.Head, PR: mark, try: try{At: r.now}}
		*cmds = append(*cmds, m.sendFix(s, text, &o.Asked.try))
		return true, ""
	}
	if a.Failed == "" && r.now.Sub(a.At) < idlePRAfter {
		return true, ""
	}
	return false, a.said("asked it for its next step", "ask it for its next step")
}

// sendFix sends text to s: into its inbox when it has claimed one on this
// machine, else typed into its pane unless something is open there for the
// user. When it cannot, t says why and the watch judges again.
func (m *Model) sendFix(s sessions.Session, text string, t *try) tea.Cmd {
	h, inbox := m.herdr, s.Name
	if s.Kid != nil && s.Kid.Inbox != "" {
		inbox = s.Kid.Inbox
	}
	send := func(cx context.Context) error {
		if s.Machine == "" && inbox != "" {
			if ok, err := nilsson.Send(inbox, text); ok || err != nil {
				return err
			}
		}
		if h.AgentPrompt(cx, s.Machine, s.Pane, s.Status) != nilsson.PromptNone {
			return errors.New("its pane has something open for the user, or cannot be read")
		}
		return h.Prompt(cx, s.Machine, s.Who(), text)
	}
	return func() tea.Msg {
		cx, cancel := ctx()
		defer cancel()
		err := send(cx)
		if err == nil {
			return nil
		}
		return applyMsg(func(m *Model) tea.Cmd {
			t.Failed = oneLine(err.Error())
			m.saveWatch()
			return m.watchCmd()
		})
	}
}

var pauseLine = regexp.MustCompile(`(?m)^[-*] *pause:`)

// paused reports whether a `- pause:` standing order holds, as capacity.sh reads it.
func (m *Model) paused() bool {
	b, err := os.ReadFile(sidePath(m.ov.decisions, ".orders.md"))
	return err == nil && pauseLine.Match(b)
}

// windowReset is when the 5-hour window a limit at at hit resets, as the
// usage-window file capacity.sh reads says; zero when it does not.
func windowReset(at time.Time) time.Time {
	path := os.Getenv("CAPACITY_USAGE")
	if path == "" {
		path = filepath.Join(agentDir(), "usage-window.json")
	}
	var f struct {
		ResetsAt int64 `json:"resets_at"`
	}
	b, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(b, &f) != nil {
		return time.Time{}
	}
	if reset := time.Unix(f.ResetsAt, 0); reset.After(at) && reset.Sub(at) <= sessions.Window {
		return reset
	}
	return time.Time{}
}

// agentDir is pi's config directory.
func agentDir() string {
	if dir := os.Getenv("PI_CODING_AGENT_DIR"); dir != "" {
		return dir
	}
	home, _ := os.UserHomeDir() // none: no files
	return filepath.Join(home, ".pi", "agent")
}
