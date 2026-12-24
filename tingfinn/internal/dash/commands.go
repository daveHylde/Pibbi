package dash

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// The board commands: how herr-nilsson changes the decisions file, each change
// made under its lock (nilsson.EditDecisions), so no writer loses another's. The
// board, running or not, reads it from the file. Three do not: reply files an
// answer in the messages file (field.go), applied adds a record to the applied
// records (applied.go), close closes a finished row's tab (close.go).

// CommandUsage lists the board commands.
const CommandUsage = `tingfinn waiting add|done|move, upcoming add|drop,
         adopted add|drop, yours add|drop,
         parked add|drop, set, reply, applied add, close
         (all with --decisions <file>)
       tingfinn tmp-clean [-n|--dry-run]`

// Commands runs the board commands.
type Commands struct {
	Herdr nilsson.Herdr
	// GitHub is the client of repo, which close reads.
	GitHub func(repo string) GitHub
	// Repo is the current directory's repository, asked only when neither
	// --repo nor the decisions file names one.
	Repo func(context.Context) (string, error)
	Now  func() time.Time
	// TmpRoot is the temp directory tmp-clean cleans, CacheDir the user's cache
	// directory with the session folders and shared caches. Neither has a
	// default here.
	TmpRoot, CacheDir string
	// replaced by tmp-clean's tests
	statTmp func(string) (fsUse, error)
	unlink  func(dirfd int, name string, flags int) error
	proc    string
	fresh   time.Duration
	walked  func(path string) // after an entry is walked
	uid     int
	// the inodes of the socket files that are bound
	boundSockets func() (map[uint32]bool, error)
}

// IsCommand reports whether name is the first word of a board command.
func IsCommand(name string) bool {
	return slices.Contains([]string{"waiting", "upcoming", "adopted", "yours", "parked", "set", "reply", "applied", "close", "tmp-clean"}, name)
}

// list is a repeatable flag.
type list []string

func (l *list) String() string     { return strings.Join(*l, ",") }
func (l *list) Set(s string) error { *l = append(*l, s); return nil }

// command is one board command: flags declares its own, run checks them and
// returns the change to make to the decisions file.
type command struct {
	flags func(fs *flag.FlagSet, a *cmdArgs)
	run   func(c Commands, cx context.Context, a cmdArgs) (func(nilsson.Fields) error, error)
}

// cmdArgs is every board command's flags; each declares those it takes.
type cmdArgs struct {
	decisions, repo                                       string
	tab, action, what, urgency, unblocks, machine, mail   string
	item, short, waitsFor, gate, lane, name, title, inbox string
	label, goal, mergeMode, priorityAt, reason            string
	issue, pr, at, to, sessionsMax                        int
	parallelWith, also, after                             list
	incident                                              *bool // --production-incident; nil = not named
}

func strFlag(fs *flag.FlagSet, p *string, name string) { fs.StringVar(p, name, "", "") }
func intFlag(fs *flag.FlagSet, p *int, name string)    { fs.IntVar(p, name, 0, "") }

// incidentFlag is --production-incident, =false to take the mark off.
func incidentFlag(fs *flag.FlagSet, a *cmdArgs) {
	fs.BoolFunc("production-incident", "", func(s string) error {
		v, err := strconv.ParseBool(s)
		a.incident = &v
		return err
	})
}

func itemFlags(fs *flag.FlagSet, a *cmdArgs) {
	strFlag(fs, &a.tab, "tab")
	strFlag(fs, &a.action, "action")
	strFlag(fs, &a.machine, "machine")
	intFlag(fs, &a.issue, "issue")
}

var commands = map[string]command{
	"waiting add": {func(fs *flag.FlagSet, a *cmdArgs) {
		itemFlags(fs, a)
		strFlag(fs, &a.what, "what")
		strFlag(fs, &a.urgency, "urgency")
		strFlag(fs, &a.unblocks, "unblocks")
		strFlag(fs, &a.mail, "mail")
		intFlag(fs, &a.pr, "pr")
		intFlag(fs, &a.at, "at")
		incidentFlag(fs, a)
	}, Commands.waitingAdd},
	"waiting done": {itemFlags, Commands.waitingDone},
	"waiting move": {func(fs *flag.FlagSet, a *cmdArgs) {
		itemFlags(fs, a)
		intFlag(fs, &a.to, "to")
		strFlag(fs, &a.urgency, "urgency")
		incidentFlag(fs, a)
	}, Commands.waitingMove},
	"upcoming add": {func(fs *flag.FlagSet, a *cmdArgs) {
		strFlag(fs, &a.what, "what")
		intFlag(fs, &a.issue, "issue")
		fs.Var(&a.also, "also", "")
		strFlag(fs, &a.short, "short")
		strFlag(fs, &a.waitsFor, "waits-for")
		fs.Var(&a.after, "after", "")
		strFlag(fs, &a.gate, "gate")
		strFlag(fs, &a.lane, "lane")
	}, Commands.upcomingAdd},
	"upcoming drop": {func(fs *flag.FlagSet, a *cmdArgs) {
		strFlag(fs, &a.what, "what")
		intFlag(fs, &a.issue, "issue")
	}, Commands.upcomingDrop},
	"adopted add": {func(fs *flag.FlagSet, a *cmdArgs) {
		strFlag(fs, &a.name, "name")
		strFlag(fs, &a.tab, "tab")
		strFlag(fs, &a.machine, "machine")
		strFlag(fs, &a.title, "title")
		strFlag(fs, &a.inbox, "inbox")
		intFlag(fs, &a.issue, "issue")
		intFlag(fs, &a.pr, "pr")
	}, Commands.adoptedAdd},
	"adopted drop": {func(fs *flag.FlagSet, a *cmdArgs) {
		strFlag(fs, &a.name, "name")
		strFlag(fs, &a.machine, "machine")
	}, Commands.adoptedDrop},
	"yours add":  {func(fs *flag.FlagSet, a *cmdArgs) { strFlag(fs, &a.label, "label") }, Commands.yoursAdd},
	"yours drop": {func(fs *flag.FlagSet, a *cmdArgs) { strFlag(fs, &a.label, "label") }, Commands.yoursDrop},
	"parked add": {func(fs *flag.FlagSet, a *cmdArgs) {
		strFlag(fs, &a.name, "name")
		strFlag(fs, &a.machine, "machine")
		strFlag(fs, &a.reason, "reason")
	}, Commands.parkedAdd},
	"parked drop": {func(fs *flag.FlagSet, a *cmdArgs) {
		strFlag(fs, &a.name, "name")
		strFlag(fs, &a.machine, "machine")
	}, Commands.parkedDrop},
	"set": {func(fs *flag.FlagSet, a *cmdArgs) {
		strFlag(fs, &a.goal, "goal")
		strFlag(fs, &a.mergeMode, "merge-mode")
		strFlag(fs, &a.priorityAt, "priority-at")
	}, Commands.set},
}

// Run runs the board command args name and returns the line it reports; an
// error is why it refused, the file as it was.
func (c Commands) Run(cx context.Context, args []string) (string, error) {
	name, rest := args[0], args[1:]
	if name == "reply" {
		return c.reply(rest)
	}
	if name == "applied" {
		return c.applied(rest)
	}
	if name == "tmp-clean" {
		return c.tmpClean(rest)
	}
	if name == "close" {
		return c.close(cx, rest)
	}
	if name != "set" && len(rest) > 0 {
		name, rest = name+" "+rest[0], rest[1:]
	}
	cmd, ok := commands[name]
	if !ok {
		return "", fmt.Errorf("usage: %s", CommandUsage)
	}
	var a cmdArgs
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	strFlag(fs, &a.decisions, "decisions")
	strFlag(fs, &a.repo, "repo")
	cmd.flags(fs, &a)
	if err := fs.Parse(rest); err != nil {
		return "", fmt.Errorf("%s: %w", name, err)
	}
	if fs.NArg() > 0 {
		return "", fmt.Errorf("%s: unexpected %q", name, fs.Arg(0))
	}
	if a.decisions == "" {
		return "", fmt.Errorf("%s: needs --decisions <file>", name)
	}
	if a.repo == "" {
		var err error
		if a.repo, err = c.repoOf(cx, a.decisions); err != nil {
			return "", err
		}
	}
	edit, err := cmd.run(c, cx, a)
	if err == nil {
		err = nilsson.EditDecisions(a.decisions, a.repo, c.Now(), edit)
	}
	if err != nil {
		return "", fmt.Errorf("%s: %w", name, err)
	}
	return name + ": done", nil
}

// maxReply is the longest reply, in characters: the board shows a short answer.
const maxReply = 1000

// reply files herr-nilsson's answer to a board message in the messages file.
func (c Commands) reply(args []string) (string, error) {
	var decisions, text string
	var id int
	fs := flag.NewFlagSet("reply", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	strFlag(fs, &decisions, "decisions")
	strFlag(fs, &text, "text")
	intFlag(fs, &id, "id")
	if err := fs.Parse(args); err != nil {
		return "", fmt.Errorf("reply: %w", err)
	}
	text = oneLine(clean1(text))
	switch n := len([]rune(text)); {
	case fs.NArg() > 0:
		return "", fmt.Errorf("reply: unexpected %q", fs.Arg(0))
	case decisions == "":
		return "", errors.New("reply: needs --decisions <file>")
	case id <= 0:
		return "", errors.New("reply: needs --id <board message number>")
	case n == 0:
		return "", errors.New("reply: needs --text")
	case n > maxReply:
		return "", fmt.Errorf("reply: --text is %d characters, at most %d: keep it short", n, maxReply)
	}
	now := c.Now()
	err := nilsson.EditMessages(messagesPath(decisions), now, func(s *nilsson.Messages) error {
		var open []string
		for i, msg := range s.Items {
			if msg.ID == id {
				s.Items[i].Reply, s.Items[i].RepliedAt, s.Items[i].Sent = text, now.UTC(), true
				return nil
			}
			if msg.Reply == "" {
				open = append(open, strconv.Itoa(msg.ID))
			}
		}
		return fmt.Errorf("no board message %d (unanswered: %s)", id, cmp.Or(strings.Join(open, ", "), "none"))
	})
	if err != nil {
		return "", fmt.Errorf("reply: %w", err)
	}
	return "reply: done", nil
}

// repoOf is the repository the decisions file names, else the current
// directory's.
func (c Commands) repoOf(cx context.Context, path string) (string, error) {
	var f struct {
		Repo string `json:"repo"`
	}
	if b, err := os.ReadFile(path); err == nil && json.Unmarshal(b, &f) == nil && f.Repo != "" {
		return f.Repo, nil
	}
	repo, err := c.Repo(cx)
	if err != nil || repo == "" {
		return "", fmt.Errorf("cannot resolve the repository (pass --repo owner/name): %v", err)
	}
	return repo, nil
}

// items is the list at key in the decisions file.
func items(f nilsson.Fields, key string) ([]json.RawMessage, error) {
	out := []json.RawMessage{}
	if f[key] != nil {
		if err := json.Unmarshal(f[key], &out); err != nil {
			return nil, fmt.Errorf("%s: %w", key, err)
		}
	}
	return out, nil
}

// pos is the index --at or --to n (1 = first) names in a list of length l; 0
// or one past the end is the end.
func pos(n, l int) int {
	if n <= 0 || n > l {
		return l
	}
	return n - 1
}

// add puts v into the list at key at position at, unless an item there is the
// same as it; names says how an item reads, "" = not the same.
func add(key string, v any, at int, same func(json.RawMessage) string) func(nilsson.Fields) error {
	return func(f nilsson.Fields) error {
		l, err := items(f, key)
		if err != nil {
			return err
		}
		for _, it := range l {
			if s := same(it); s != "" {
				return fmt.Errorf("%s is already on %s", s, listName(key))
			}
		}
		f[key] = nilsson.Raw(slices.Insert(l, pos(at, len(l)), nilsson.Raw(v)))
		return nil
	}
}

func listName(key string) string {
	if key == "waiting" {
		return "Waiting on you"
	}
	return key
}

// pick runs change on the list at key and the index of the one item match
// names ("" = not it); none or several is refused.
func pick(key string, match func(json.RawMessage) string, change func(l []json.RawMessage, i int) []json.RawMessage) func(nilsson.Fields) error {
	return func(f nilsson.Fields) error {
		l, err := items(f, key)
		if err != nil {
			return err
		}
		var at []int
		var found []string
		for i, it := range l {
			if s := match(it); s != "" {
				at, found = append(at, i), append(found, s)
			}
		}
		switch {
		case len(at) == 0:
			return fmt.Errorf("no item on %s matches", listName(key))
		case len(at) > 1:
			return fmt.Errorf("%d items match, name one: %s", len(at), strings.Join(found, ", "))
		}
		f[key] = nilsson.Raw(change(l, at[0]))
		return nil
	}
}

func drop(l []json.RawMessage, i int) []json.RawMessage { return slices.Delete(l, i, i+1) }

// moveTo moves item i to position to (1 = first; 0 = leave it).
func moveTo(l []json.RawMessage, i, to int) []json.RawMessage {
	if to <= 0 {
		return l
	}
	it := l[i]
	l = drop(l, i)
	return slices.Insert(l, pos(to, len(l)), it)
}

func decode[T any](raw json.RawMessage) (v T) {
	_ = json.Unmarshal(raw, &v) // an item of another shape matches nothing
	return v
}

func checkUrgency(u string) error {
	if !slices.Contains([]string{"", "red", "yellow", "grey"}, u) {
		return fmt.Errorf("urgency is red, yellow or grey, not %q", u)
	}
	return nil
}

func (c Commands) waitingAdd(cx context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	w := nilsson.Waiting{Machine: a.machine, Tab: nilsson.TabLabel(a.tab), Action: a.action, What: a.what, Urgency: a.urgency,
		Issue: a.issue, Unblocks: a.unblocks, PR: a.pr, Mail: a.mail, Since: c.Now().UTC().Truncate(time.Second),
		ProductionIncident: a.incident != nil && *a.incident}
	switch {
	case w.Tab == "":
		return nil, errors.New("needs --tab, where the user acts")
	case strings.TrimSpace(w.Text()) == "":
		return nil, errors.New("needs --action or --what")
	}
	if err := checkUrgency(a.urgency); err != nil {
		return nil, err
	}
	if err := c.actionable(cx, a.repo, w); err != nil {
		return nil, err
	}
	same := c.sameTab(cx, a.repo, w.Tab)
	return add("waiting", w, a.at, func(raw json.RawMessage) string {
		o := decode[nilsson.Waiting](raw)
		if o.Machine != w.Machine || o.Text() != w.Text() || !same(o.Machine, o.Tab) {
			return ""
		}
		return strconv.Quote(w.Text())
	}), nil
}

// actionable reads herdr and refuses w unless the user can act on it now: the
// board's own readiness, a wizard tab always, and herdr must be able to tell.
func (c Commands) actionable(cx context.Context, repo string, w nilsson.Waiting) error {
	waiting := []nilsson.Waiting{w}
	tabs, err := c.Herdr.Tabs(cx, w.Machine, repo)
	if err != nil {
		return fmt.Errorf("herdr could not be read: %w", err)
	}
	others, read := otherTabs(cx, c.Herdr, w.Machine, tabs, nil, waiting)
	for _, in := range [][]nilsson.Tab{tabs, others} {
		if t := nilsson.FindTab(in, w.Tab); t != nil {
			// As others, so that no tab's panes are read for Asks: only this one.
			c.Herdr.ReadPrompts(cx, w.Machine, nil, in, map[string]bool{t.ID: true})
			break
		}
	}
	m := &Model{repo: repo, ov: ovState{tabs: map[string][]nilsson.Tab{w.Machine: tabs}}}
	if read {
		m.ov.others = map[string][]nilsson.Tab{w.Machine: others}
	}
	why, known := m.readiness(w)
	t, _ := m.waitTab(w)
	switch {
	case t != nil && isWizardTab(t.Label):
		return nil
	case why != "":
		return errors.New(why)
	case t == nil:
		return errors.New("herdr could not be read: its tab list")
	case !known:
		return errors.New("herdr could not tell whether a question or prompt is open in its tab")
	}
	return nil
}

// sameTab reports whether a tab name recorded on machine is the typed one: the
// same text, or both name one live tab (FindTab). With herdr unreadable only
// the text tells.
func (c Commands) sameTab(cx context.Context, repo, typed string) func(machine, recorded string) bool {
	typed = nilsson.TabLabel(typed)
	tabs := map[string][]nilsson.Tab{}
	return func(machine, recorded string) bool {
		recorded = nilsson.TabLabel(recorded)
		if strings.EqualFold(recorded, typed) {
			return true
		}
		if _, read := tabs[machine]; !read {
			own, _ := c.Herdr.Tabs(cx, machine, repo)
			others, _ := c.Herdr.OtherTabs(cx, machine, own)
			tabs[machine] = append(own, others...)
		}
		a, b := nilsson.FindTab(tabs[machine], typed), nilsson.FindTab(tabs[machine], recorded)
		return a != nil && b != nil && a.ID == b.ID
	}
}

// waitingMatch matches the Waiting on you item a's --tab, --action, --issue and
// --machine name.
func (c Commands) waitingMatch(cx context.Context, a cmdArgs) (func(json.RawMessage) string, error) {
	if a.tab == "" && a.action == "" && a.issue == 0 {
		return nil, errors.New("name the item with --tab, --action or --issue")
	}
	same := c.sameTab(cx, a.repo, a.tab)
	return func(raw json.RawMessage) string {
		w := decode[nilsson.Waiting](raw)
		_, _, n := splitRefs(w.What)
		if w.Issue != 0 {
			n = w.Issue
		}
		if a.tab != "" && !same(w.Machine, w.Tab) ||
			a.action != "" && !strings.EqualFold(w.Action, a.action) && !strings.EqualFold(w.What, a.action) ||
			a.issue != 0 && n != a.issue || a.machine != "" && w.Machine != a.machine {
			return ""
		}
		return fmt.Sprintf("%q (tab %q)", waitAction(w), w.Tab)
	}, nil
}

func (c Commands) waitingDone(cx context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	match, err := c.waitingMatch(cx, a)
	return pick("waiting", match, drop), err
}

func (c Commands) waitingMove(cx context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	if a.to <= 0 && a.urgency == "" && a.incident == nil {
		return nil, errors.New("needs --to, --urgency or --production-incident")
	}
	if err := checkUrgency(a.urgency); err != nil {
		return nil, err
	}
	match, err := c.waitingMatch(cx, a)
	return pick("waiting", match, func(l []json.RawMessage, i int) []json.RawMessage {
		if a.urgency != "" || a.incident != nil {
			it := decode[nilsson.Fields](l[i])
			if a.urgency != "" {
				it["urgency"] = nilsson.Raw(a.urgency)
			}
			switch {
			case a.incident == nil:
			case *a.incident:
				it["production_incident"] = nilsson.Raw(true)
			default:
				delete(it, "production_incident")
			}
			l[i] = nilsson.Raw(it)
		}
		return moveTo(l, i, a.to)
	}), err
}

// upcomingMatch matches the upcoming item for issue, or with no issue, what.
// An item's text is what, or item in one written before #410.
func upcomingMatch(issue int, what string) func(json.RawMessage) string {
	return func(raw json.RawMessage) string {
		u := decode[nilsson.Upcoming](raw)
		if u.What == "" {
			u.What = decode[struct{ Item string }](raw).Item
		}
		if issue != 0 && u.Issue == issue || issue == 0 && u.What == what {
			return strconv.Quote(u.What)
		}
		return ""
	}
}

func (c Commands) upcomingAdd(_ context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	if a.what == "" {
		return nil, errors.New("needs --what")
	}
	u := nilsson.Upcoming{Issue: a.issue, Short: a.short, What: a.what, WaitsFor: a.waitsFor, Gate: a.gate, Lane: a.lane}
	for _, s := range a.also {
		n, err := strconv.Atoi(s)
		if err != nil {
			return nil, fmt.Errorf("--also is an issue number, not %q", s)
		}
		u.Also = append(u.Also, n)
	}
	for _, s := range a.after {
		issue, on, _ := strings.Cut(s, ":")
		n, err := strconv.Atoi(issue)
		if err != nil || !slices.Contains([]string{"merge", "apply", "apply:staging"}, on) {
			return nil, fmt.Errorf("--after is <issue>:merge or <issue>:apply (prod), or <issue>:apply:staging, not %q", s)
		}
		u.After = append(u.After, nilsson.After{Issue: n, On: on})
	}
	return add("upcoming", u, 0, upcomingMatch(u.Issue, u.What)), nil
}

func (c Commands) upcomingDrop(_ context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	if a.issue == 0 && a.what == "" {
		return nil, errors.New("name the item with --issue or --what")
	}
	return pick("upcoming", upcomingMatch(a.issue, a.what), drop), nil
}

func adoptedMatch(name, machine string) func(json.RawMessage) string {
	return func(raw json.RawMessage) string {
		if k := decode[nilsson.Kid](raw); k.Name == name && k.Machine == machine {
			return strconv.Quote(name)
		}
		return ""
	}
}

func (c Commands) adoptedAdd(_ context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	if a.name == "" {
		return nil, errors.New("needs --name")
	}
	if a.inbox == "" {
		a.inbox = a.name
	}
	k := nilsson.Kid{Name: a.name, Machine: a.machine, Tab: a.tab, Inbox: a.inbox, Issue: a.issue, PR: a.pr, Title: a.title}
	return add("adopted", k, 0, adoptedMatch(a.name, a.machine)), nil
}

func (c Commands) adoptedDrop(_ context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	return pick("adopted", adoptedMatch(a.name, a.machine), drop), nil
}

func (c Commands) yoursMatch(cx context.Context, a cmdArgs) func(json.RawMessage) string {
	same := c.sameTab(cx, a.repo, a.label)
	return func(raw json.RawMessage) string {
		if s := decode[string](raw); same("", s) {
			return strconv.Quote(s)
		}
		return ""
	}
}

func (c Commands) yoursAdd(cx context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	if a.label == "" {
		return nil, errors.New("needs --label")
	}
	return add("yours", a.label, 0, c.yoursMatch(cx, a)), nil
}

func (c Commands) yoursDrop(cx context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	return pick("yours", c.yoursMatch(cx, a), drop), nil
}

func parkedMatch(name, machine string) func(json.RawMessage) string {
	return func(raw json.RawMessage) string {
		if p := decode[nilsson.Parked](raw); strings.EqualFold(p.Name, name) && p.Machine == machine {
			return strconv.Quote(p.Name)
		}
		return ""
	}
}

// parkedAdd parks a session; one parked already gets the new reason.
func (c Commands) parkedAdd(_ context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	p := nilsson.Parked{Name: a.name, Machine: a.machine, Reason: oneLine(clean1(a.reason)), Since: c.Now().UTC().Truncate(time.Second)}
	switch {
	case p.Name == "":
		return nil, errors.New("needs --name, the session's name")
	case strings.TrimSpace(p.Reason) == "":
		return nil, errors.New("needs --reason: why, and what it waits for")
	}
	return func(f nilsson.Fields) error {
		l, err := items(f, "parked")
		if err != nil {
			return err
		}
		match := parkedMatch(p.Name, p.Machine)
		l = slices.DeleteFunc(l, func(raw json.RawMessage) bool { return match(raw) != "" })
		f["parked"] = nilsson.Raw(append(l, nilsson.Raw(p)))
		return nil
	}, nil
}

func (c Commands) parkedDrop(_ context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	if a.name == "" {
		return nil, errors.New("needs --name, the session's name")
	}
	return pick("parked", parkedMatch(a.name, a.machine), drop), nil
}

func (c Commands) set(_ context.Context, a cmdArgs) (func(nilsson.Fields) error, error) {
	switch {
	case a.goal == "" && a.mergeMode == "" && a.priorityAt == "":
		return nil, errors.New("nothing to set: --goal, --merge-mode or --priority-at")
	case !slices.Contains([]string{"", "all", "safe-only", "none"}, a.mergeMode):
		return nil, fmt.Errorf("merge mode is all, safe-only or none, not %q", a.mergeMode)
	}
	var priorityAt string // HH:MM, as dispatch.sh reads it
	if a.priorityAt != "" {
		t, err := time.Parse("15:04", a.priorityAt)
		if err != nil {
			return nil, fmt.Errorf("--priority-at is HH:MM, not %q", a.priorityAt)
		}
		priorityAt = t.Format("15:04")
	}
	return func(f nilsson.Fields) error {
		if priorityAt != "" {
			f["priority_at"] = nilsson.Raw(priorityAt)
		}
		if a.goal != "" {
			f["goal"] = nilsson.Raw(a.goal)
		}
		if a.mergeMode != "" {
			f["merge_mode"] = nilsson.Raw(nilsson.MergeMode{Mode: a.mergeMode, SetAt: c.Now().Format("2006-01-02")})
		}
		return nil
	}, nil
}
