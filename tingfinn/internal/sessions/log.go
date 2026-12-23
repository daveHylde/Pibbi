// Package sessions finds a repo's agent sessions on every herdr machine and
// reads from their logs what the watch needs: when each last made progress, the
// error it stopped on, the decide: nobody answered and the work it waits for.
package sessions

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// ownWorkMax is how long a session's subagent, workflow or background command
// counts as its own running work after it was started or one of the session's
// subagents last wrote to its log; after that it may well hang, so the session
// is watched as if it had none.
const ownWorkMax = time.Hour

const (
	maxText   = 300 // characters of an error or a question kept as evidence
	maxFailed = 50  // failing calls remembered per session
	maxNotes  = 12  // entries kept as the extract of a session's log
	maxAsked  = 20  // open questions remembered per session
	noteChars = 300 // characters of each
)

// Note is one entry of a log in short, its secrets masked.
type Note struct {
	At   time.Time `json:"at"`
	Text string    `json:"text"`
}

// Log is what a session's log says so far. It is carried from round to round
// (and over a restart), each round reading only what was appended since.
type Log struct {
	Source string `json:"source,omitempty"` // the file it was read from, on the session's machine
	Offset int64  `json:"offset,omitempty"` // how much of Source was read

	// Progress is the last entry that moved the session on: anything but a
	// call that failed the same way before, and an error.
	Progress time.Time `json:"progress"`
	Tool     string    `json:"tool,omitempty"` // its last tool call
	ToolAt   time.Time `json:"tool_at"`
	Error    string    `json:"error,omitempty"` // what it stopped on; "" once it went on
	ErrorAt  time.Time `json:"error_at"`
	Decide   string    `json:"decide,omitempty"` // the oldest open question it mailed; "" when none
	DecideAt time.Time `json:"decide_at"`
	// Gates is the ready gate's last outcome for each PR: queued, held,
	// waiting, decide, verify, unread or not-ready.
	Gates map[int]string `json:"gates,omitempty"`
	// Gate and GatePR are the one outcome in a state saved before Gates.
	Gate   string `json:"gate,omitempty"`
	GatePR int    `json:"gate_pr,omitempty"`

	Asked  []question           `json:"asked,omitempty"`  // its open questions, oldest first
	Calls  map[string]call      `json:"calls,omitempty"`  // tool calls with no result yet, by id
	Jobs   map[string]time.Time `json:"jobs,omitempty"`   // background subagents and commands with no end yet, by id
	Failed []string             `json:"failed,omitempty"` // calls whose last result was a failure, oldest first
	Recent []Note               `json:"recent,omitempty"` // the last entries in short, oldest first
	// ChildAt is when a subagent of the session, a workflow's too, last wrote
	// to its own log.
	ChildAt time.Time `json:"child_at"`
}

// call is a tool call waiting for its result.
type call struct {
	At    time.Time `json:"at"`
	Sig   string    `json:"sig"`             // what it does, without its wording
	Sends []send    `json:"sends,omitempty"` // the mails it sends
	Mail  bool      `json:"mail,omitempty"`  // its output may show the session mail
	Gate  bool      `json:"gate,omitempty"`  // it runs the ready gate
	Agent bool      `json:"agent,omitempty"` // a subagent it waits for
}

// clone is l sharing nothing with it: Read runs off the board's goroutine.
func (l Log) clone() Log {
	l.Calls, l.Jobs, l.Failed = maps.Clone(l.Calls), maps.Clone(l.Jobs), slices.Clone(l.Failed)
	l.Recent, l.Asked, l.Gates = slices.Clone(l.Recent), slices.Clone(l.Asked), maps.Clone(l.Gates)
	return l
}

// Held reports whether the ready gate's last outcome for pr was that it held it.
func (l Log) Held(pr int) bool {
	if g, ok := l.Gates[pr]; ok {
		return g == "held"
	}
	return l.Gate == "held" && l.GatePR == pr
}

// alive is when work started at at last showed life. A log does not say which
// job wrote it, so one running subagent keeps all of the session's alive.
func (l Log) alive(at time.Time) time.Time {
	if l.ChildAt.After(at) {
		return l.ChildAt
	}
	return at
}

// OwnWork reports whether the session waits at now for a subagent, workflow or
// background command of its own.
func (l Log) OwnWork(now time.Time) bool {
	for _, at := range l.Jobs {
		if now.Sub(l.alive(at)) < ownWorkMax {
			return true
		}
	}
	for _, c := range l.Calls {
		if c.Agent && now.Sub(l.alive(c.At)) < ownWorkMax {
			return true
		}
	}
	return false
}

// Waits says, for a mail about the session, which work it started has not
// reported at now; "" = none.
func (l Log) Waits(now time.Time) string {
	var waits []string
	silent := false // a subagent wrote since one of them started, and then stopped
	add := func(what string, at time.Time) {
		waits = append(waits, fmt.Sprintf("%s (started %d min ago)", what, int(now.Sub(at).Minutes())))
		silent = silent || l.ChildAt.After(at)
	}
	for _, id := range slices.Sorted(maps.Keys(l.Jobs)) {
		add(id, l.Jobs[id])
	}
	for _, id := range slices.Sorted(maps.Keys(l.Calls)) {
		if c := l.Calls[id]; c.Agent {
			add("a subagent call", c.At)
		}
	}
	if len(waits) == 0 {
		return ""
	}
	out := "; no report from " + strings.Join(waits, ", ")
	if silent {
		out += fmt.Sprintf(", its subagents silent for %d min", int(now.Sub(l.ChildAt).Minutes()))
	}
	return out
}

// entry is one line of a session log, in pi's shape or the other one read here (the "ID" shape: logs found by session ID).
type entry struct {
	Type        string          `json:"type"`
	Timestamp   time.Time       `json:"timestamp"`
	Content     json.RawMessage `json:"content"` // a pi custom_message's, an ID-shape queue operation's
	IsSidechain bool            `json:"isSidechain"`
	IsAPIError  bool            `json:"isApiErrorMessage"`
	Message     struct {
		Role         string          `json:"role"`
		Content      json.RawMessage `json:"content"`
		StopReason   string          `json:"stopReason"`
		ErrorMessage string          `json:"errorMessage"`
		ToolCallID   string          `json:"toolCallId"`
		IsError      bool            `json:"isError"`
		Details      json.RawMessage `json:"details"`
	} `json:"message"`
}

// block is one part of a message: text, a tool call or (ID shape) a result.
type block struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"` // pi
	Input     json.RawMessage `json:"input"`     // ID shape
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Content   json.RawMessage `json:"content"`
}

// blocks reads a message's content, a string or a list of blocks.
func blocks(raw json.RawMessage) []block {
	var s string
	if json.Unmarshal(raw, &s) == nil && s != "" {
		return []block{{Type: "text", Text: s}}
	}
	var bs []block
	_ = json.Unmarshal(raw, &bs) // neither: no blocks
	return bs
}

func text(raw json.RawMessage) string {
	var out []string
	for _, b := range blocks(raw) {
		if b.Text != "" {
			out = append(out, b.Text)
		}
	}
	return strings.Join(out, "\n")
}

// Read takes in the entries in b, appended to the log since the last Read, and
// reports whether there were any.
func (l *Log) Read(b []byte) bool {
	any := false
	for _, line := range bytes.Split(b, []byte("\n")) {
		var e entry
		if json.Unmarshal(line, &e) != nil || e.Timestamp.IsZero() {
			continue // a line cut by the tail, or one with no time
		}
		any = true
		l.entry(e)
	}
	return any
}

func (l *Log) entry(e entry) {
	switch {
	case e.IsSidechain: // a subagent's entry in its parent's log
		l.progress(e.Timestamp)
	case e.Type == "custom_message" || e.Type == "queue-operation":
		l.input(text(e.Content), e.Timestamp, false)
	case e.IsAPIError || e.Message.Role == "assistant" && e.Message.StopReason == "error":
		msg := e.Message.ErrorMessage
		if msg == "" {
			msg = text(e.Message.Content)
		}
		if msg == "" {
			msg = "an error with no message"
		}
		l.Error, l.ErrorAt = short(msg), e.Timestamp
		l.note(e.Timestamp, "error", msg, false)
	case e.Message.Role == "assistant" && e.Message.StopReason == "aborted": // the user stopped it
	case e.Message.Role == "assistant":
		l.assistant(e)
	case e.Message.Role == "toolResult":
		var d struct{ Status, AgentID string }
		_ = json.Unmarshal(e.Message.Details, &d) // other tools' details have other shapes
		job := ""
		if d.Status == "background" {
			job = d.AgentID
		}
		l.result(e.Message.ToolCallID, text(e.Message.Content), job, e.Message.IsError, e.Timestamp)
	case e.Message.Role == "user":
		for _, b := range blocks(e.Message.Content) {
			if b.Type == "tool_result" {
				l.result(b.ToolUseID, text(b.Content), "", b.IsError, e.Timestamp)
			} else if b.Text != "" {
				l.input(b.Text, e.Timestamp, true)
			}
		}
	}
}

func (l *Log) progress(at time.Time) {
	if at.After(l.Progress) {
		l.Progress = at
	}
}

func (l *Log) assistant(e entry) {
	l.Error = ""
	calls, fresh := 0, false
	for _, b := range blocks(e.Message.Content) {
		if b.Type == "text" {
			l.note(e.Timestamp, "said", b.Text, false)
		}
		if b.Type != "toolCall" && b.Type != "tool_use" {
			continue
		}
		calls++
		raw := b.Arguments
		if b.Type == "tool_use" {
			raw = b.Input
		}
		var args map[string]any
		_ = json.Unmarshal(raw, &args) // no arguments: the name alone
		c := newCall(b.Name, args, e.Timestamp)
		if !slices.Contains(l.Failed, c.Sig) {
			fresh = true
		}
		if l.Calls == nil {
			l.Calls = map[string]call{}
		}
		l.Calls[b.ID] = c
		l.Tool, l.ToolAt = describe(b.Name, args), e.Timestamp
		l.note(e.Timestamp, "call", called(b.Name, args), false)
		if b.Name == "TaskStop" || b.Name == "KillShell" {
			for _, k := range []string{"task_id", "shell_id"} {
				if id, _ := args[k].(string); id != "" {
					delete(l.Jobs, id)
				}
			}
		}
	}
	if calls == 0 || fresh {
		l.progress(e.Timestamp)
	}
}

var (
	bgStarted = regexp.MustCompile(`^(?:Command running in background with ID: |Async agent launched[\s\S]*?\nagentId: |Workflow "[^\n]*" started in the background\.\nTask ID: )([A-Za-z0-9_-]+)`)
	taskEnded = regexp.MustCompile(`<task-id>([^<]+)</task-id>`)
	gateSaid  = regexp.MustCompile(`(?m)^(queued|held|waiting|decide|verify|unread|not-ready) #(\d+): *(.*)`)
	readsMail = regexp.MustCompile(`mail\.sh["']?\s+(?:send|take|wait)\b|ready-gate\.sh`)
	gateID    = regexp.MustCompile(`\bas (q\d+)\b`)
	fromMail  = regexp.MustCompile(`(?m)^\s*from [^:\n]+:`)
	fetched   = regexp.MustCompile(`^Agent: (\S+)\nType: [^\n]*\| Status: (\w+)`) // get_subagent_result
)

func newCall(name string, args map[string]any, at time.Time) call {
	c := call{At: at}
	what := map[string]any{}
	for k, v := range args {
		switch k {
		case "reasoning", "description", "timeout": // its wording, not what it does
		default:
			what[k] = v
		}
	}
	b, _ := json.Marshal(what) // decoded from JSON
	c.Sig = name + " " + sum(b)
	cmd, _ := args["command"].(string)
	c.Sends, c.Mail = sends(cmd), readsMail.MatchString(cmd)
	c.Gate = strings.Contains(cmd, "ready-gate.sh")
	switch name {
	case "Agent", "Task", "mcp__custom-tools__Agent":
		c.Agent = true
	}
	return c
}

// result takes in a tool call's result; job is the background work it started,
// when its details name one.
func (l *Log) result(id, out, job string, failed bool, at time.Time) {
	c, known := l.Calls[id]
	delete(l.Calls, id)
	kind := "result"
	if failed {
		kind = "failed"
	}
	l.note(at, kind, out, true)
	repeat := false
	if known {
		i := slices.Index(l.Failed, c.Sig)
		repeat = failed && i >= 0
		switch {
		case failed && i < 0:
			l.Failed = append(l.Failed, c.Sig)
			if len(l.Failed) > maxFailed {
				l.Failed = l.Failed[1:]
			}
		case !failed && i >= 0:
			l.Failed = slices.Delete(l.Failed, i, i+1)
		}
	}
	if !repeat {
		l.progress(at)
	}
	if m := bgStarted.FindStringSubmatch(out); m != nil {
		job = m[1]
	}
	// A result fetched this way sends no notification.
	if f := fetched.FindStringSubmatch(out); f != nil && strings.HasPrefix(c.Sig, "get_subagent_result ") && f[2] != "running" && f[2] != "queued" {
		delete(l.Jobs, f[1])
	}
	if job != "" {
		if l.Jobs == nil {
			l.Jobs = map[string]time.Time{}
		}
		l.Jobs[job] = at
	}
	if c.Mail { // unread mail that held a question back, or that it took
		l.answers(out)
	}
	l.sent(c.Sends, out, failed, at)
	if !c.Gate {
		return
	}
	for _, m := range gateSaid.FindAllStringSubmatch(out, -1) {
		n, _ := strconv.Atoi(m[2]) // digits
		if l.Gates == nil {
			l.Gates = map[int]string{}
		}
		l.Gates[n] = m[1]
		if m[1] == "unread" {
			continue // it stopped before asking: its question, if any, is as it was
		}
		// What the gate says now replaces its question; if it went on, that was answered.
		merge := "merge #" + m[2] + "?"
		l.Asked = slices.DeleteFunc(l.Asked, func(q question) bool { return strings.HasPrefix(q.Text, merge) })
		l.oldest()
		if m[1] == "decide" {
			id := ""
			if a := gateID.FindStringSubmatch(m[3]); a != nil {
				id = a[1]
			}
			l.ask(id, short(merge+" "+m[3]), at)
		}
	}
}

// input takes in what the session was given: the user's words, a mail or a
// notice. prompt: it came as a message of the user's.
func (l *Log) input(s string, at time.Time, prompt bool) {
	if s == "" {
		return
	}
	l.Error = ""
	l.progress(at)
	l.note(at, "got", s, false)
	// A call that never got a result, its process killed, is not waited for.
	maps.DeleteFunc(l.Calls, func(_ string, c call) bool {
		last := c.At
		if c.Agent {
			last = l.alive(last)
		}
		return at.Sub(last) > ownWorkMax
	})
	for _, m := range taskEnded.FindAllStringSubmatch(s, -1) {
		delete(l.Jobs, strings.TrimSpace(m[1]))
	}
	// Someone typing in its tab has seen the question.
	typed := prompt && !fromMail.MatchString(s) && !strings.HasPrefix(s, "<") &&
		!strings.HasPrefix(s, "Stop hook feedback") && !strings.HasPrefix(s, "This session is being continued")
	if typed {
		l.Asked = nil
		l.oldest()
		return
	}
	l.answers(s)
}

// describe is a tool call in a few words: its name and what it runs or reads.
func describe(name string, args map[string]any) string {
	if v := subject(args); v != "" {
		return name + ": " + cut(strings.Join(strings.Fields(v), " "), 100)
	}
	return name
}

// subject is what a tool call is about: its command, path or the like.
func subject(args map[string]any) string {
	for _, k := range []string{"command", "path", "file_path", "url", "query", "pattern"} {
		if v, _ := args[k].(string); v != "" {
			return v
		}
	}
	return ""
}

// called is describe uncut, for a note.
func called(name string, args map[string]any) string {
	return name + ": " + subject(args)
}

// note keeps text as one short line of the extract, its end when tail. It masks
// before it cuts: a secret cut in half is not known for one.
func (l *Log) note(at time.Time, kind, text string, tail bool) {
	text = strings.Join(strings.Fields(Mask(text)), " ")
	if text == "" {
		return
	}
	if r := []rune(text); tail && len(r) > noteChars {
		text = "…" + string(r[len(r)-noteChars+1:])
	}
	l.Recent = append(l.Recent, Note{At: at, Text: kind + ": " + cut(text, noteChars)})
	if len(l.Recent) > maxNotes {
		l.Recent = slices.Delete(l.Recent, 0, len(l.Recent)-maxNotes)
	}
}

func short(s string) string { return cut(strings.Join(strings.Fields(s), " "), maxText) }

func cut(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}
