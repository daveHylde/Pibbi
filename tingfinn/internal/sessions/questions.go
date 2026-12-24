package sessions

import (
	"regexp"
	"slices"
	"strings"
	"time"
)

// Which questions a session has open, read from its log: the mail command
// (mail.sh) gives each one an id, and only an answer or withdrawal naming that
// id closes it.

// question is one the session mailed and nobody answered yet. ID is "" from a
// session on the old rules, whose mail command made none.
type question struct {
	ID   string    `json:"id,omitempty"`
	Text string    `json:"text"`
	At   time.Time `json:"at"`
}

// send is one mail a command sends.
type send struct {
	Mail     int    `json:"mail,omitempty"`     // which of the command's mails it is an item of
	Numbered bool   `json:"numbered,omitempty"` // the mail command prints an id for it
	Ask      string `json:"ask,omitempty"`      // the question it asks herr-nilsson
	ID       string `json:"id,omitempty"`       // the id that question already has: passed on
	Withdraw string `json:"withdraw,omitempty"` // the question it takes back
}

var (
	// A mail's kind: its first words, after its sender and urgency.
	opening = regexp.MustCompile(`(?i)^(?:- )?(?:from [^:\n]+: *)?(?:(?:urgent|incident): *)?`)
	// The start of an item (mail.sh's `item`): a batch holds several, each with
	// its own id.
	item     = regexp.MustCompile(`(?im)^(?:- )?(?:from [^:\n]+: *)?(?:(?:urgent|incident): *)?(?:(?:decide|stuck|waiting|ask the user|decided|withdraw|instruction) [qi]\d+:|withdraw all:|(?:decide|stuck|waiting|ask the user|decided|instruction|user asks|progress):)`)
	numbered = regexp.MustCompile(`(?i)^(?:decide|stuck|waiting|ask the user|instruction):`)
	asksFor  = regexp.MustCompile(`(?im)^(?:- )?(?:from [^:\n]+: *)?(?:(?:urgent|incident): *)?(decide(?: (q\d+))?:(?s:.*))`)
	takes    = regexp.MustCompile(`(?im)^(?:- )?(?:from [^:\n]+: *)?(?:(?:urgent|incident): *)?withdraw (q\d+):`)
	// An answer or withdrawal, of the question named or (decided:) of none.
	closes = regexp.MustCompile(`(?im)(?:^(?:- )?|\bfrom [^:\n]+: *)(?:(?:urgent|incident): *)?(?:(?:decided|ask the user|withdraw) (q\d+):|decided:)`)
	// Every question the session has open is taken back at once.
	withdrawsAll = regexp.MustCompile(`(?im)(?:^(?:- )?|\bfrom [^:\n]+: *)(?:(?:urgent|incident): *)?withdraw all:`)
	printed      = regexp.MustCompile(`(?m)^[qi]\d+$`)
	// The second form is a mail to another machine that failed.
	notSent = regexp.MustCompile(`(?m)^(?:mail\.sh: (?:\S+ on .+: )?not sent|agent_blocked)`)
	// What the mail command prints of each mail, in the order they ran: its ids,
	// or one line that it was not sent.
	outcome = regexp.MustCompile(`(?m)^(?:[qi]\d+$|mail\.sh: (?:\S+ on .+: )?not sent|agent_blocked$)`)
	// Another machine's refusal (mail.sh's exit 3, 4 or 5): its own line, then
	// this one's of the same mail.
	farRefusal = regexp.MustCompile(`(?m)^((?:mail\.sh: not sent.*|agent_blocked(?:\nagent_blocked: .*)?)\n)mail\.sh: \S+ on .+: not sent \(exit [345]\)$`)
)

// sends reads the mails cmd sends; one only named, in quotes, a comment or a
// heredoc, is none.
func sends(cmd string) []send {
	var out []send
	mail := 0
	for _, words := range shellCommands(cmd) {
		for i := 1; i+2 < len(words); i++ {
			mailSh := words[i] == "send" && strings.HasSuffix(words[i-1], "mail.sh")
			if !mailSh && !(words[i] == "prompt" && words[i-1] == "agent") {
				continue
			}
			to, text := words[i+1], strings.Join(words[i+2:], " ")
			for _, part := range items(text) {
				s := send{Mail: mail, Numbered: mailSh && numbered.MatchString(opening.ReplaceAllString(part, ""))}
				if m := asksFor.FindStringSubmatch(part); m != nil && (strings.HasPrefix(to, "herr-nilsson") || strings.Contains(to, "$")) {
					s.Ask, s.ID = short(strings.TrimRight(m[1], "\n ")), strings.ToLower(m[2])
				}
				if m := takes.FindStringSubmatch(part); m != nil {
					s.Withdraw = strings.ToLower(m[1])
				}
				out = append(out, s)
			}
			mail++
			break
		}
	}
	return out
}

// items splits a mail into its items, a preamble before the first one among
// them.
func items(text string) []string {
	var out []string
	from := 0
	for _, at := range item.FindAllStringIndex(text, -1) {
		if at[0] > from {
			out, from = append(out, text[from:at[0]]), at[0]
		}
	}
	return append(out, text[from:])
}

var heredoc = regexp.MustCompile(`^<<-?[ \t]*\\?["']?([A-Za-z_][A-Za-z0-9_]*)["']?`)

// shellCommands splits cmd into its simple commands, each a list of words with
// their quotes taken off. Heredoc bodies and comments are left out.
func shellCommands(cmd string) [][]string {
	var (
		out   [][]string
		words []string
		word  strings.Builder
		ends  []string // delimiters of the heredocs opened on this line
		in    bool     // a word is open
	)
	endWord := func() {
		if in {
			words = append(words, word.String())
		}
		word.Reset()
		in = false
	}
	endCommand := func() {
		endWord()
		if len(words) > 0 {
			out = append(out, words)
		}
		words = nil
	}
	for i := 0; i < len(cmd); i++ {
		switch c := cmd[i]; {
		case c == '\\' && i+1 < len(cmd):
			i++
			if cmd[i] != '\n' {
				word.WriteByte(cmd[i])
				in = true
			}
		case c == '\'' || c == '"':
			in = true
			for i++; i < len(cmd) && cmd[i] != c; i++ {
				if c == '"' && cmd[i] == '\\' && i+1 < len(cmd) && strings.IndexByte("\"\\$`\n", cmd[i+1]) >= 0 {
					if i++; cmd[i] == '\n' {
						continue
					}
				}
				word.WriteByte(cmd[i])
			}
		case c == '#' && !in:
			for i+1 < len(cmd) && cmd[i+1] != '\n' {
				i++
			}
		case c == '<' && heredoc.MatchString(cmd[i:]) && (i == 0 || cmd[i-1] != '<'):
			endWord()
			m := heredoc.FindStringSubmatch(cmd[i:])
			ends = append(ends, m[1])
			i += len(m[0]) - 1
		case c == ' ' || c == '\t':
			endWord()
		case c == '>' || c == '<':
			if in && strings.Trim(word.String(), "0123456789") == "" {
				word.Reset() // the 2 of 2>&1
				in = false
			}
			endCommand() // what it redirects to is no argument
			if i+1 < len(cmd) && cmd[i+1] == '&' {
				i++
			}
		case c == '\n':
			endCommand()
			for _, end := range ends {
				for i+1 < len(cmd) {
					line, _, _ := strings.Cut(cmd[i+1:], "\n")
					i = min(i+1+len(line), len(cmd)-1)
					if strings.TrimLeft(line, "\t") == end {
						break
					}
				}
			}
			ends = nil
		case strings.IndexByte(";&|()", c) >= 0:
			endCommand()
		default:
			word.WriteByte(c)
			in = true
		}
	}
	endCommand()
	return out
}

// sent takes in the result of a command that sends ss: its questions are open,
// but for one refused or held back, and its withdrawals close theirs.
func (l *Log) sent(ss []send, out string, failed bool, at time.Time) {
	refused := notSent.MatchString(out)
	number(ss, out, failed)
	for _, s := range ss {
		ok := !failed && !refused
		if s.Withdraw != "" && ok {
			l.close(s.Withdraw)
		}
		// An id printed says it was sent, whatever came after it in the command.
		if s.Ask != "" && (ok || s.Numbered && s.ID != "") {
			l.ask(s.ID, s.Ask, at)
		}
	}
}

// number gives each sent mail of ss the ids out prints for it.
func number(ss []send, out string, failed bool) {
	ids := printed.FindAllString(out, -1)
	var numbered []int
	for i, s := range ss {
		if s.Numbered {
			numbered = append(numbered, i)
		}
	}
	lines := outcome.FindAllString(farRefusal.ReplaceAllString(out, "${1}"), -1)
	refusals := len(lines) - len(ids)
	if len(ids) >= len(numbered) || refusals == 0 && !failed {
		for i := len(numbered) - 1; i >= 0 && len(ids) > 0; i-- { // the last lines are the last mails' ids
			ss[numbered[i]].ID, ids = ids[len(ids)-1], ids[:len(ids)-1]
		}
		return
	}
	// A mail was not sent: walk the mails and the lines together.
	if refusals == 0 {
		lines = append(lines, "") // the failed one's line was thrown away
	}
	got := map[int]string{}
	at := 0
	for i := 0; i < len(numbered) && at < len(lines); {
		n := 1 // the items of one mail: all sent, or none
		for i+n < len(numbered) && ss[numbered[i+n]].Mail == ss[numbered[i]].Mail {
			n++
		}
		if !printed.MatchString(lines[at]) {
			at++
		} else {
			for k := 0; k < n && at < len(lines) && printed.MatchString(lines[at]); k++ {
				got[numbered[i+k]] = lines[at]
				at++
			}
		}
		i += n
	}
	// A line left over is another mail's refusal, and then which mail was
	// refused cannot be told: better to miss a question than to report one that
	// was never sent.
	if at < len(lines) {
		return
	}
	for i, id := range got {
		ss[i].ID = id
	}
}

func (l *Log) ask(id, text string, at time.Time) {
	if id != "" {
		l.Asked = slices.DeleteFunc(l.Asked, func(q question) bool { return q.ID == id })
	}
	l.Asked = append(l.Asked, question{ID: id, Text: text, At: at})
	if len(l.Asked) > maxAsked {
		l.Asked = l.Asked[1:]
	}
	l.oldest()
}

// answers closes what s, a mail or a notice, answers or withdraws.
func (l *Log) answers(s string) {
	if withdrawsAll.MatchString(s) {
		l.Asked = nil
		l.oldest()
	}
	for _, m := range closes.FindAllStringSubmatch(s, -1) {
		l.close(strings.ToLower(m[1]))
	}
}

// close closes the question id. One whose id is not known here may be it; an
// answer without an id ("") is for those, or for the only one open.
func (l *Log) close(id string) {
	named := func(q question) bool { return id != "" && q.ID == id }
	unknown := func(q question) bool { return q.ID == "" }
	switch {
	case slices.ContainsFunc(l.Asked, named):
		l.Asked = slices.DeleteFunc(l.Asked, named)
	case slices.ContainsFunc(l.Asked, unknown):
		l.Asked = slices.DeleteFunc(l.Asked, unknown)
	case id == "" && len(l.Asked) == 1:
		l.Asked = nil
	}
	l.oldest()
}

// oldest keeps Decide the question open the longest.
func (l *Log) oldest() {
	l.Decide = ""
	if len(l.Asked) > 0 {
		l.Decide, l.DecideAt = l.Asked[0].Text, l.Asked[0].At
	}
}
