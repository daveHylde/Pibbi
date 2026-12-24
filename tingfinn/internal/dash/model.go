// Package dash is tingfinn's one screen: the dashboard rows, their keys and
// the modals they open.
package dash

import (
	"context"
	"fmt"
	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
	"os"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/sessions"
)

var (
	accent   = lipgloss.Color("14")
	dim      = lipgloss.NewStyle().Faint(true)
	bold     = lipgloss.NewStyle().Bold(true)
	titleSt  = lipgloss.NewStyle().Bold(true).Foreground(accent)
	selFocus = lipgloss.NewStyle().Reverse(true)
	errSt    = lipgloss.NewStyle().Foreground(lipgloss.Color("1"))
	okSt     = lipgloss.NewStyle().Foreground(lipgloss.Color("2"))
	warnSt   = lipgloss.NewStyle().Foreground(lipgloss.Color("3"))
	doneSt   = lipgloss.NewStyle().Foreground(lipgloss.Color("6"))
	plain    = lipgloss.NewStyle()
)

// autowrapOff stops the terminal wrapping a line that fills the last column.
const autowrapOff = "\x1b[?7l"

// Model is the root bubbletea model.
type Model struct {
	c GitHub
	// Forge reads the priority board; New sets it to c, a Gitea backend
	// can replace it.
	Forge forge.Board
	repo  string
	herdr nilsson.Herdr
	w, h  int
	ov    ovState
	rows  []ovRow
	cur   int // index into rows of the selected row; -1 when none is selectable
	modal modal
	field field

	status    string
	statusErr bool
	busy      int

	// RunsTrain: this dashboard runs the merge train, so quitting stops it.
	RunsTrain bool
	// StopRounds has the merge train and the dispatcher end after their round,
	// or says which did not before cx ended and leaves them running;
	// ResumeRounds starts them again. Both for a restart asked for (restart.go).
	StopRounds   func(cx context.Context) error
	ResumeRounds func()
	restarting   bool
	// Watch: this is the board herr-nilsson starts (with the dispatcher), so
	// it mails herr-nilsson each problem of a session or a tab, and a stall, until
	// it is gone, and closes a done session's tab once its PR merged (watch.go).
	Watch bool
	watch watch
	// askJudge is one call to the judge (askHaiku).
	askJudge func(cx context.Context, system, prompt string) (string, error)
	// readSessions reads every session of a repo (sessions.Reader).
	readSessions func(cx context.Context, repo string, kids []nilsson.Kid, prev map[string]sessions.Log) sessions.Round
	// TmpDir is the temp directory whose file system's fullness is read
	// (tmpfull.go); "" = not read.
	TmpDir     string
	statTmp    func(dir string) (fsUse, error)
	measureTmp func(dir string, want func(name string) bool) ([]entryUse, error)
	procs      func() []proc
	tmp        tmpFull
	// Set by WatchTemp: the folder for the boards' lock and what a runaway was
	// told, the session folders' root and the sessions' state files. "" = the
	// session folders are not looked at.
	tmpState, sessionRoot, sessionStates string
	folders                              folderSizes
	tmpLock                              *os.File
	leader                               bool // this board acts for the machine
	// The runaway watch (runaway.go): what it keeps, and how it stops a command.
	runs  runaways
	stops map[string]time.Time // by place: zero while it is stopped, then when that ended
	spots map[string]*spot
	// a look at the temp directory, or at the session folders, is under way
	lookingTmp, lookingFolders bool
	started                    func(pid int) string
	kill                       func(pid int, sig syscall.Signal) error
	sleep                      func(time.Duration)
	// CleanTmp starts a run of tmp-clean; nil starts none.
	CleanTmp  func() error
	cleanedAt time.Time
	// ReadyGate is the merge-train skill's ready-gate.sh, which e runs; "" = none.
	ReadyGate string
	// SlotsScript is Pibbi's scripts/slots.ts; "" = no slots card and no order.
	SlotsScript string
	slots       func(ctx context.Context, script string, args ...string) ([]byte, error)
	// Remind: how often to remind the user about the top waiting item that is
	// not red; 0 = no reminders (a new item still pings).
	Remind time.Duration
	pings  pings
	now    func() time.Time
}

// GitHub is what the board reads and writes of a repo, in GitHub's words:
// gh.Client, or gitea.Client for a repo on Gitea.
type GitHub interface {
	forge.Board
	OpenPRs(ctx context.Context) ([]gh.OpenPR, []time.Time, error)
	Landed(ctx context.Context, n int) (bool, error)
	Finished(ctx context.Context, n int) (bool, error)
	TriageIssues(ctx context.Context) ([]gh.TriageIssue, error)
	WorkflowRuns(ctx context.Context) ([]gh.Run, error)
	PRState(ctx context.Context, n int) (string, error)
	PRDisableAutoMerge(ctx context.Context, n int) error
}

// New returns the dashboard for repo ("owner/name") reading herr-nilsson's
// decisions file and the dispatcher's sessions file (kids) at those paths ("" = none).
func New(c GitHub, repo, decisions, kids string) *Model {
	h := nilsson.Herdr{Run: nilsson.ExecHerdr}
	return &Model{c: c, Forge: c, repo: repo, herdr: h, readSessions: (&sessions.Reader{Herdr: h, Shell: sessions.Shell}).Read, ov: ovState{decisions: decisions, sessions: kids}, w: 80, h: 24, cur: -1, field: newField(),
		Remind: DefaultRemind, now: time.Now, slots: Slots, askJudge: askHaiku, statTmp: statFS, measureTmp: measureDir, procs: userProcs, started: startedAt, kill: syscall.Kill, sleep: time.Sleep}
}

// applyMsg runs on the UI goroutine: background loads report through it.
type applyMsg func(m *Model) tea.Cmd

// actionMsg reports a finished write.
type actionMsg struct {
	done string
	err  error
}

// Notice is a message that sets the status line to text.
func Notice(text string) tea.Msg { return statusMsg{text: text} }

// statusMsg sets the status line.
type statusMsg struct {
	text string
	err  error
}

func ctx() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 2*time.Minute)
}

// Init reads the files, starts the tick and the first live loads.
func (m *Model) Init() tea.Cmd {
	m.ov.trainPath = nilsson.TrainPath(m.repo)
	m.ovFiles(true)
	m.ovRebuild()
	return tea.Batch(m.ovTickCmd(), m.ovLoad(true, true))
}

func (m *Model) ovTickCmd() tea.Cmd {
	return tea.Tick(ovTick, func(time.Time) tea.Msg {
		return applyMsg(func(m *Model) tea.Cmd { return m.ovOnTick() })
	})
}

func (m *Model) ovOnTick() tea.Cmd {
	m.ov.ticks++
	m.ovFiles(false)
	m.ovRebuild() // relative times move
	return tea.Batch(m.ovTickCmd(), m.ovLoadEach(m.ov.ticks%ovLocalEvery == 0, m.ov.ticks%ovRemoteEvery == 0, m.ov.ticks%ovSlowEvery == 0), m.pingCmd(), m.watchCmd(), m.restartCmd(), m.tmpCmd())
}

// nilssonAgent is herr-nilsson's agent name, from the JSON's repo when it names one.
func (m *Model) nilssonAgent() string {
	return clean1(nilsson.NilssonAgent(m.docRepo()))
}

// docRepo is the repo the board files name, else the one tingfinn was started on.
func (m *Model) docRepo() string {
	if m.ov.doc != nil && m.ov.doc.Repo != "" {
		return m.ov.doc.Repo
	}
	return m.repo
}

// nilssonTeller is herr-nilsson's name now and a func that sends text to it (teller).
func (m *Model) nilssonTeller() (string, func(context.Context, string) error) {
	return m.teller(m.nilssonAgent())
}

// askerTeller is teller for the session in the tab the waiting item w names; nil
// when no session on the board has that tab.
func (m *Model) askerTeller(w nilsson.Waiting) (string, func(context.Context, string) error) {
	t, _ := m.waitTab(w)
	if t == nil {
		t = &nilsson.Tab{Label: w.Tab}
	}
	if m.ov.doc == nil {
		return "", nil
	}
	k, ok := kidFor(m.ov.doc.Kids, w.Machine, *t)
	if !ok || k.Name == "" {
		return "", nil
	}
	return m.tellerAt(k.Machine, clean1(k.Name), clean1(k.Inbox))
}

// ownerTeller is the name of whoever owns pr on the board now and a func that
// sends text to it (teller), in this order: the sessions file's
// session listing pr, then its owners, then an adopted session listing pr; then
// the unfinished session of its branch or issue (prSession), else herr-nilsson. A session's inbox is its own when it names one.
func (m *Model) ownerTeller(pr int) (string, func(context.Context, string) error) {
	if d := m.ov.doc; d != nil {
		kid := func(adopted bool) (string, func(context.Context, string) error) {
			for _, k := range d.Kids {
				if k.Adopted == adopted && k.PR == pr && k.Name != "" {
					return m.tellerAt(k.Machine, clean1(k.Name), clean1(k.Inbox))
				}
			}
			return "", nil
		}
		if name, tell := kid(false); tell != nil {
			return name, tell
		}
		if o := clean1(d.Owners[pr]); o != "" && o != "herr-nilsson" {
			return m.teller(o)
		}
		if name, tell := kid(true); tell != nil {
			return name, tell
		}
		ps := m.prSet()
		if p, ok := ps.open(pr); ok {
			who := m.prSession(p, ps)
			for _, k := range d.Kids {
				if k.Name == who && who != "" && !finished(k) {
					return m.tellerAt(k.Machine, clean1(k.Name), clean1(k.Inbox))
				}
			}
		}
	}
	return m.nilssonTeller()
}

// teller returns agent and a func that sends text to it on this machine: into
// its inbox when it has claimed one, so nothing is typed into the input field
// the user may be writing in, else through herdr agent prompt. The func runs in
// a command, off the model, so it reads nothing the UI changes.
func (m *Model) teller(agent string) (string, func(context.Context, string) error) {
	return m.tellerAt("", agent, "")
}

// tellerAt is teller for agent on machine ("" = this one), whose inbox is
// inbox ("" = its name). Only this machine's inboxes are reachable.
func (m *Model) tellerAt(machine, agent, inbox string) (string, func(context.Context, string) error) {
	h := m.herdr
	if inbox == "" {
		inbox = agent
	}
	return agent, func(cx context.Context, text string) error {
		if machine == "" {
			if ok, err := nilsson.Send(inbox, text); ok || err != nil {
				return err
			}
		}
		return h.Prompt(cx, machine, agent, text)
	}
}

// ovRebuild re-renders the rows for the current width, keeping the cursor on
// the same row.
func (m *Model) ovRebuild() {
	prev, alt := "", ""
	if r, ok := m.selected(); ok {
		prev, alt = r.key, r.alt
	}
	w := max(10, m.w-2)
	m.field.over = nil
	m.rows = m.ovRows(w, false)
	// Which messages fit beside the field is known once the rows are: those
	// that do not are lines of the board, so the rows are built again.
	if m.field.over = m.placeMessages(w); len(m.field.over) > 0 {
		m.rows = m.ovRows(w, false)
		m.placeMessages(w)
	}
	cur := m.cur
	if prev == "" { // start below the dashboard: at what waits on the user
		for i, r := range m.rows {
			if r.sel && !strings.HasPrefix(r.key, pullKey) {
				cur = i
				break
			}
		}
		if i := slices.IndexFunc(m.rows, func(r ovRow) bool { return r.rank == 1 }); i >= 0 {
			cur = i
		}
	}
	found := slices.IndexFunc(m.rows, func(r ovRow) bool { return r.key == prev })
	if found < 0 && prev != "" { // an item came to the line, or left it
		found = slices.IndexFunc(m.rows, func(r ovRow) bool { return r.alt == prev || alt != "" && r.key == alt })
	}
	if found >= 0 {
		cur = found
	}
	m.cur = m.selectable(max(0, cur), 1)
}

// selectable returns the selectable row nearest i, searching in direction d
// first; -1 when there is none.
func (m *Model) selectable(i, d int) int {
	for _, s := range []int{d, -d} {
		for j := i; j >= 0 && j < len(m.rows); j += s {
			if m.rows[j].sel {
				return j
			}
		}
	}
	return -1
}

func (m *Model) selected() (ovRow, bool) {
	if m.cur < 0 || m.cur >= len(m.rows) {
		return ovRow{}, false
	}
	return m.rows[m.cur], m.rows[m.cur].sel
}

// move steps the cursor n selectable rows (negative: up), stopping at the ends.
func (m *Model) move(n int) {
	d := 1
	if n < 0 {
		d, n = -1, -n
	}
	for ; n > 0 && m.cur >= 0; n-- {
		for j := m.cur + d; j >= 0 && j < len(m.rows); j += d {
			if m.rows[j].sel {
				m.cur = j
				break
			}
		}
	}
}

func (m *Model) setStatus(s string, isErr bool) { m.status, m.statusErr = s, isErr }

// act runs a write in the background with a busy status.
func (m *Model) act(a confirmAct) tea.Cmd {
	m.busy++
	m.setStatus(a.busy+"…", false)
	return func() tea.Msg {
		cx, cancel := ctx()
		defer cancel()
		if a.outcome != nil {
			done, err := a.outcome(cx)
			return actionMsg{done: done, err: err}
		}
		return actionMsg{done: a.done, err: a.run(cx)}
	}
}

func (m *Model) ask(a confirmAct) { m.modal = &confirmModal{a: a} }

// Update handles messages.
func (m *Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.w, m.h = msg.Width, msg.Height
		m.ovRebuild()
		return m, nil
	case applyMsg:
		return m, msg(m)
	case actionMsg:
		m.busy--
		if msg.err != nil {
			m.setStatus(oneLine(msg.err.Error()), true)
			return m, nil
		}
		m.setStatus(msg.done, false)
		if m.ovFiles(false) { // t rewrote the decisions file
			m.ovRebuild()
		}
		return m, m.ovLoad(true, true)
	case statusMsg:
		if msg.err != nil {
			m.setStatus(oneLine(msg.err.Error()), true)
		} else {
			m.setStatus(msg.text, false)
		}
		return m, nil
	case tea.KeyMsg:
		if msg.String() == "ctrl+c" {
			return m, tea.Quit
		}
		if m.modal != nil {
			return m, m.modal.update(m, msg)
		}
		if m.field.on {
			return m, m.fieldUpdate(msg)
		}
		return m, m.key(msg.String())
	}
	if m.modal != nil {
		return m, m.modal.update(m, msg)
	}
	if m.field.on { // a paste arrives as its own message
		return m, m.fieldUpdate(msg)
	}
	return m, nil
}

func (m *Model) key(k string) tea.Cmd {
	page := max(1, (m.h-4)/3)
	switch k {
	case "q":
		if n := m.queued(); m.RunsTrain && n > 0 {
			m.ask(confirmAct{prompt: fmt.Sprintf("Quit and stop the merge train with %d PRs queued?", n), quit: true})
			return nil
		}
		return tea.Quit
	case "j", "down":
		m.move(1)
	case "k", "up":
		m.move(-1)
	case "ctrl+d", "pgdown":
		m.move(page)
	case "ctrl+u", "pgup":
		m.move(-page)
	case "g", "home":
		m.cur = m.selectable(0, 1)
	case "G", "end":
		m.cur = m.selectable(len(m.rows)-1, -1)
	case "tab":
		m.nextWait()
	case "n":
		m.nextReady()
	case "enter", "l":
		return m.ovEnter()
	case "r":
		m.ovFiles(true)
		m.ovRebuild()
		return m.ovLoad(true, true)
	case "w":
		return m.focusField()
	case "?":
		m.modal = helpModal{}
	default:
		r, _ := m.selected()
		for _, a := range m.actions() {
			if a.key == k {
				return a.run(m, r)
			}
		}
	}
	return nil
}

// nextWait selects the item with the number after the selected line's, or ▶1.
func (m *Model) nextWait() {
	at, _ := m.selected()
	first, next := -1, -1
	for i, r := range m.rows {
		switch r.rank {
		case 1:
			first = i
		case 0:
			continue
		}
		if at.rank != 0 && r.rank == at.rank+1 {
			next = i
		}
	}
	if next < 0 {
		next = first
	}
	if next >= 0 {
		m.cur = next
	}
}

// ovEnter goes to the selected row's place to act: its tab (focused when on
// this machine). A row with no session tab does nothing, one of an item on
// another machine says where.
func (m *Model) ovEnter() tea.Cmd {
	r, ok := m.selected()
	if !ok {
		return nil
	}
	switch {
	// An item's line has no session tab to go to but one on the item's machine.
	case r.wait != nil && (r.tab == nil || r.wait.Tab != "" && r.tab.Machine != r.wait.Machine):
		if r.wait.Machine != "" {
			m.setStatus(clean1("on "+r.wait.Machine+": tab "+r.wait.Tab), false)
		}
	case r.tab != nil && r.tab.Machine != "":
		m.setStatus(clean1(fmt.Sprintf("on %s: tab [%d] %s", r.tab.Machine, r.tab.Pos, r.tab.Label)), false)
	case r.tab != nil:
		h, id := m.herdr, r.tab.ID
		return func() tea.Msg {
			cx, cancel := ctx()
			defer cancel()
			if err := h.Focus(cx, id); err != nil {
				return statusMsg{err: err}
			}
			return statusMsg{text: "focused " + id}
		}
	}
	return nil
}

// title is the header: repo, and with the board files herr-nilsson's agent.
func (m *Model) title() string {
	title := "tingfinn · " + m.repo
	if m.hasBoard() {
		title += " · " + m.nilssonAgent()
	}
	return title
}

// View draws the screen: the rows in a pane, the messages beside the field, the
// field, the status line, any modal over them.
func (m *Model) View() string {
	title := m.title()
	h := max(3, m.h-2-len(m.field.beside))
	below := append(slices.Clone(m.field.beside), m.fieldView(), m.statusLine())
	screen := autowrapOff + pane(title, m.lines(m.w-2, h-2), m.w, h) + "\n" + strings.Join(below, "\n")
	if m.modal != nil {
		screen = overlay(screen, box(m.modal.view(m)), m.w, m.h)
	}
	return screen
}

// lines lays the rows out as lines, scrolled to keep the cursor row in view.
func (m *Model) lines(w, h int) []string {
	if len(m.rows) == 0 {
		return []string{dim.Render("Nothing here.")}
	}
	var lines []string
	cs, ce := 0, 0
	first, last := m.selectable(0, 1), m.selectable(len(m.rows)-1, -1)
	for i, r := range m.rows {
		if i == m.cur && r.sel {
			cs, ce = len(lines), len(lines)+len(r.lines)+len(r.notes)-1
			for _, l := range r.lines {
				if r.from > 0 {
					lines = append(lines, ansi.Truncate(l, r.from, "")+selFocus.Render(ansi.TruncateLeft(ansi.Strip(l), r.from, "")))
					continue
				}
				p := ansi.Truncate(ansi.Strip(l), w, "…")
				p += strings.Repeat(" ", max(0, w-ansi.StringWidth(p)))
				if r.rank > 0 {
					lines = append(lines, readyLine(r, p, w, true))
					continue
				}
				if rest, ok := strings.CutPrefix(p, r.mark.mark+r.bad); ok && r.mark.mark+r.bad != "" {
					lines = append(lines, firstMark(r.mark, r.bad)+selFocus.Render(rest))
					continue
				}
				lines = append(lines, selFocus.Render(p))
			}
			lines = append(lines, r.notes...)
			continue
		}
		for _, l := range r.lines {
			if r.rank > 0 {
				l = readyLine(r, l, w, false)
			}
			lines = append(lines, l)
		}
		lines = append(lines, r.notes...)
	}
	top := clamp(m.ov.top, 0, max(0, len(lines)-h))
	if cs < top {
		top = cs
	}
	if ce >= top+h {
		top = ce - h + 1
	}
	switch m.cur {
	case first:
		top = max(0, ce-h+1) // the lines above the first item come into view, it stays in
	case last:
		top = max(0, len(lines)-h) // so do the lines below the last
	}
	m.ov.top = top
	return lines[top:min(len(lines), top+h)]
}

func (m *Model) statusLine() string {
	var left string
	switch {
	case m.status != "" && m.statusErr:
		left = errSt.Render("✗ " + m.status)
	case m.busy > 0:
		left = warnSt.Render("⟳ " + m.status)
	default:
		left = m.status
	}
	var hints []string
	for _, a := range m.actions() {
		hints = append(hints, a.key+" "+a.hint)
	}
	if slices.ContainsFunc(m.rows, func(r ovRow) bool { return r.rank > 0 }) {
		hints = append(hints, "n waiting")
	}
	hints = append(hints, "? help", "q quit")
	if m.field.on {
		tab := "tab general"
		if m.field.general {
			tab = "tab about the row"
		}
		hints = []string{"enter send", tab, "esc keep draft"}
	}
	right := dim.Render(strings.Join(hints, " · "))
	lw := ansi.StringWidth(left)
	if lw+ansi.StringWidth(right)+2 > m.w {
		right = ""
	}
	gap := max(1, m.w-lw-ansi.StringWidth(right))
	return ansi.Truncate(left+strings.Repeat(" ", gap)+right, m.w, "…")
}

// pane draws a rounded box with the title in the top border.
func pane(title string, lines []string, w, h int) string {
	if w < 4 || h < 2 {
		return ""
	}
	bc := lipgloss.NewStyle().Foreground(accent)
	inner := w - 2
	title = ansi.Truncate(clean1(title), inner, "…")
	out := []string{bc.Render("╭") + titleSt.Render(title) + bc.Render(strings.Repeat("─", inner-ansi.StringWidth(title))+"╮")}
	for i := 0; i < h-2; i++ {
		l := ""
		if i < len(lines) {
			l = ansi.Truncate(lines[i], inner, "…")
		}
		out = append(out, bc.Render("│")+l+strings.Repeat(" ", max(0, inner-ansi.StringWidth(l)))+bc.Render("│"))
	}
	out = append(out, bc.Render("╰"+strings.Repeat("─", inner)+"╯"))
	return strings.Join(out, "\n")
}

func box(s string) string {
	return lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(accent).Padding(1, 2).Render(s)
}

// overlay draws fg centred over bg.
func overlay(bg, fg string, w, h int) string {
	lines := strings.Split(bg, "\n")
	for len(lines) < h {
		lines = append(lines, "")
	}
	fl := strings.Split(fg, "\n")
	fw := lipgloss.Width(fg)
	x, y := max(0, (w-fw)/2), max(0, (h-len(fl))/2)
	for i, l := range fl {
		if y+i >= len(lines) {
			break
		}
		b := lines[y+i]
		left := ansi.Truncate(b, x, "")
		left += strings.Repeat(" ", max(0, x-ansi.StringWidth(left)))
		right := ansi.TruncateLeft(b, x+fw, "")
		lines[y+i] = left + "\x1b[0m" + l + "\x1b[0m" + right
	}
	return strings.Join(lines, "\n")
}

func relTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	d := time.Since(t)
	switch {
	case d < time.Minute:
		return "now"
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d.Minutes()))
	case d < 24*time.Hour:
		return fmt.Sprintf("%dh", int(d.Hours()))
	case d < 14*24*time.Hour:
		return fmt.Sprintf("%dd", int(d.Hours()/24))
	case d < 60*24*time.Hour:
		return fmt.Sprintf("%dw", int(d.Hours()/24/7))
	case d < 365*24*time.Hour:
		return fmt.Sprintf("%dmo", int(d.Hours()/24/30))
	}
	return fmt.Sprintf("%dy", int(d.Hours()/24/365))
}

var htmlComment = regexp.MustCompile(`(?s)<!--.*?-->`)

// clean1 strips escape sequences, HTML comments and control characters from
// untrusted text so it cannot drive the terminal, flattened to one line.
func clean1(s string) string {
	s = htmlComment.ReplaceAllString(ansi.Strip(s), "")
	s = strings.ReplaceAll(s, "\t", "    ")
	return strings.Map(func(r rune) rune {
		if r == '\n' {
			return ' '
		}
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
}

func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

func clamp(v, lo, hi int) int { return max(lo, min(v, hi)) }

// queued is how many PRs the running train has queued.
func (m *Model) queued() int {
	if m.ov.train == nil || !m.ov.train.Running {
		return 0
	}
	return len(m.ov.train.Queue)
}
