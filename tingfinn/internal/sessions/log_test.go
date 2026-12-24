package sessions

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)

func ts(min int) string { return t0.Add(time.Duration(min) * time.Minute).Format(time.RFC3339Nano) }

func piCall(min int, id, cmd, reasoning string) string {
	return fmt.Sprintf(`{"type":"message","timestamp":%q,"message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","id":%q,"name":"bash","arguments":{"command":%q,"reasoning":%q}}]}}`, ts(min), id, cmd, reasoning)
}

func piResult(min int, id, text string, failed bool) string {
	return fmt.Sprintf(`{"type":"message","timestamp":%q,"message":{"role":"toolResult","toolCallId":%q,"toolName":"bash","isError":%t,"content":[{"type":"text","text":%q}]}}`, ts(min), id, failed, text)
}

func piUser(min int, text string) string {
	return fmt.Sprintf(`{"type":"message","timestamp":%q,"message":{"role":"user","content":[{"type":"text","text":%q}]}}`, ts(min), text)
}

func piSay(min int, text string) string {
	return fmt.Sprintf(`{"type":"message","timestamp":%q,"message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":%q}]}}`, ts(min), text)
}

func read(l Log, lines ...string) Log {
	l.Read([]byte(strings.Join(lines, "\n")))
	return l
}

func at(min int) time.Time { return t0.Add(time.Duration(min) * time.Minute) }

func TestARepeatedFailingCallIsNoProgress(t *testing.T) {
	l := read(Log{},
		piCall(0, "a", "bun test", "run the tests"), piResult(1, "a", "boom", true),
		piCall(5, "b", "bun test", "try once more"), piResult(6, "b", "boom", true),
		piCall(10, "c", "bun test", "and again"), piResult(11, "c", "boom", true))
	if !l.Progress.Equal(at(1)) {
		t.Errorf("progress at %v, want the first failure", l.Progress)
	}
	// The first failure has left the tail: what was remembered still counts.
	l = read(l, piCall(20, "d", "bun test", "x"), piResult(21, "d", "boom", true))
	if !l.Progress.Equal(at(1)) {
		t.Errorf("a repeat in a later tail moved progress to %v", l.Progress)
	}
	if got := read(l, piCall(22, "e", "bun test", "x"), piResult(23, "e", "ok", false)); !got.Progress.Equal(at(23)) {
		t.Errorf("its success: progress at %v", got.Progress)
	}
	if got := read(l, piCall(22, "e", "ls", "x")); !got.Progress.Equal(at(22)) || !strings.Contains(got.Tool, "ls") || !got.ToolAt.Equal(at(22)) {
		t.Errorf("a new call: %+v", got)
	}
}

func TestAnErrorHoldsUntilTheSessionGoesOn(t *testing.T) {
	stop := `{"type":"message","timestamp":"` + ts(3) + `","message":{"role":"assistant","stopReason":"error","errorMessage":"Usage quota exceeded\nresets 1:30 PM","content":[]}}`
	l := read(Log{}, piSay(1, "hello"), stop, `{"type":"custom","customType":"pibbi-task-name","timestamp":"`+ts(4)+`"}`)
	if l.Error != "Usage quota exceeded resets 1:30 PM" || !l.ErrorAt.Equal(at(3)) || !l.Progress.Equal(at(1)) {
		t.Errorf("error = %+v", l)
	}
	if l = read(l, piUser(5, "go on")); l.Error != "" {
		t.Errorf("error kept after new input: %q", l.Error)
	}
	idShape := `{"type":"assistant","timestamp":"` + ts(3) + `","isApiErrorMessage":true,"error":"rate_limit","message":{"role":"assistant","content":[{"type":"text","text":"You've hit your weekly limit"}]}}`
	if l := read(Log{}, idShape); l.Error != "You've hit your weekly limit" {
		t.Errorf("ID-shape error = %+v", l)
	}
}

func TestADecideIsOpenUntilDecided(t *testing.T) {
	send := `~/x/mail.sh send herr-nilsson-r 'from spec1-owner: decide: A or B? I recommend A'`
	l := read(Log{}, piCall(0, "a", send, ""), piResult(1, "a", "", false))
	if !strings.HasPrefix(l.Decide, "decide: A or B? I recommend A") || !l.DecideAt.Equal(at(1)) {
		t.Fatalf("decide = %+v", l)
	}
	if got := read(l, piUser(2, "from ci-watch: PR #4 green")); got.Decide == "" {
		t.Error("another mail answered it")
	}
	if got := read(l, piUser(2, "from herr-nilsson: decided: A, because it is smaller")); got.Decide != "" {
		t.Errorf("still open after decided: %q", got.Decide)
	}
	if got := read(l, piUser(2, "from herr-nilsson: decided q7: A, because it is smaller")); got.Decide != "" {
		t.Errorf("still open after decided q7: %q", got.Decide)
	}
	// A mail that failed to send asked nothing, nor does a command that only names the word.
	if got := read(Log{}, piCall(0, "a", send, ""), piResult(1, "a", "no", true)); got.Decide != "" {
		t.Error("a failed send counts as asked")
	}
	if got := read(Log{}, piCall(0, "a", "grep -rn 'decide:' skills", ""), piResult(1, "a", "mail.sh send", false)); got.Decide != "" {
		t.Error("a grep counts as asked")
	}
}

func TestTheReadyGatesOutcomeIsRead(t *testing.T) {
	gate := "~/x/ready-gate.sh 12"
	l := read(Log{}, piCall(0, "a", gate, ""), piResult(1, "a", "held #12: hold: infra; nothing was queued\n", true))
	if !l.Held(12) {
		t.Errorf("held = %+v", l)
	}
	l = read(l, piCall(2, "b", gate, ""), piResult(3, "b", "decide #12: asked herr-nilsson-r (mode none); wait for the yes, nothing was queued", true))
	if l.Gates[12] != "decide" || !strings.Contains(l.Decide, "merge #12?") {
		t.Errorf("decide = %+v", l)
	}
	l = read(l, piCall(4, "c", gate+" --yes", ""), piResult(5, "c", "queued #12: auto-merge on; the merge train lands it", false))
	if l.Gates[12] != "queued" || l.Decide != "" {
		t.Errorf("queued = %+v", l)
	}
	l = read(l, piCall(9, "w", gate, ""), piResult(10, "w", "waiting #12: after #9 (shares a.go); nothing was queued", true))
	if l.Gates[12] != "waiting" {
		t.Errorf("waiting = %+v", l)
	}
	l = read(l, piCall(11, "u", gate, ""), piResult(12, "u", "unread #12: unread mail came first, so nothing was queued or asked; run this alone and read all it prints, then run the gate again: ~/x/mail.sh take spec1-owner", true))
	if l.Gates[12] != "unread" {
		t.Errorf("unread = %+v", l)
	}
	// Stopped by other mail, the gate asked nothing anew: its earlier question is still open.
	l = read(l, piCall(13, "d", gate, ""), piResult(14, "d", "decide #12: asked herr-nilsson-r as q5 (mode none); wait for the yes, nothing was queued", true),
		piCall(15, "v", gate, ""), piResult(16, "v", "unread #12: unread mail came first, so nothing was queued or asked; run this alone and read all it prints, then run the gate again: ~/x/mail.sh take spec1-owner", true))
	if l.Gates[12] != "unread" || !strings.Contains(l.Decide, "merge #12?") {
		t.Errorf("unread after decide = %+v", l)
	}
}

func TestOwnWorkRunsUntilItReports(t *testing.T) {
	bg := `{"type":"message","timestamp":"` + ts(1) + `","message":{"role":"toolResult","toolCallId":"a","toolName":"Agent","isError":false,"content":[{"type":"text","text":"Agent started in background."}],"details":{"status":"background","agentId":"3e8d-1"}}}`
	done := `{"type":"custom_message","customType":"subagent-notification","timestamp":"` + ts(9) + `","content":"<task-notification>\n<task-id>3e8d-1</task-id>"}`
	l := read(Log{}, bg)
	if !l.OwnWork(at(30)) || l.OwnWork(at(1).Add(ownWorkMax)) {
		t.Errorf("own work = %+v", l.Jobs)
	}
	if got := read(l, done); got.OwnWork(at(30)) {
		t.Errorf("still running after its notification: %+v", got.Jobs)
	}
	// ID shape: a background shell and agent, and the notice that ends one.
	res := func(id, text string) string {
		return fmt.Sprintf(`{"type":"user","timestamp":%q,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":%q,"content":[{"type":"text","text":%q}]}]}}`, ts(2), id, text)
	}
	l = read(Log{}, res("x", "Command running in background with ID: buwmf8ki9. Output is being written to: /tmp/x"), res("y", "Async agent launched successfully. (internal)\nagentId: a5dd74 (internal ID)"))
	if len(l.Jobs) != 2 {
		t.Fatalf("ID-shape jobs = %+v", l.Jobs)
	}
	l = read(l, `{"type":"user","timestamp":"`+ts(3)+`","message":{"role":"user","content":"<task-notification>\n<task-id>buwmf8ki9</task-id>"}}`,
		`{"type":"assistant","timestamp":"`+ts(4)+`","message":{"role":"assistant","content":[{"type":"tool_use","id":"z","name":"TaskStop","input":{"task_id":"a5dd74"}}]}}`)
	if len(l.Jobs) != 0 {
		t.Errorf("ID-shape jobs after they ended = %+v", l.Jobs)
	}
	// A subagent it waits on in the foreground.
	l = read(Log{}, `{"type":"assistant","timestamp":"`+ts(4)+`","message":{"role":"assistant","content":[{"type":"tool_use","id":"z","name":"Task","input":{"prompt":"x"}}]}}`)
	if !l.OwnWork(at(30)) {
		t.Error("a foreground subagent is no own work")
	}
	if got := l.Waits(at(94)); got != "; no report from a subagent call (started 90 min ago)" {
		t.Errorf("waits = %q", got)
	}
}

func TestATailOfNothingReadableStillCountsAsNews(t *testing.T) {
	var l Log
	if l.Read([]byte("half a line of an image")) {
		t.Error("claims it read an entry")
	}
}

func TestEntriesThatAreNoOrdinaryTurn(t *testing.T) {
	l := read(Log{}, `{"type":"assistant","isSidechain":true,"timestamp":"`+ts(4)+`","message":{"role":"assistant","content":[]}}`)
	if !l.Progress.Equal(at(4)) {
		t.Errorf("a subagent's entry: progress at %v", l.Progress)
	}
	l = read(l, `{"type":"message","timestamp":"`+ts(5)+`","message":{"role":"assistant","stopReason":"aborted","content":[]}}`,
		`{"type":"custom_message","timestamp":"`+ts(6)+`","content":""}`)
	if l.Error != "" || !l.Progress.Equal(at(4)) {
		t.Errorf("an aborted turn and an empty notice = %+v", l)
	}
	l = read(l, `{"type":"message","timestamp":"`+ts(7)+`","message":{"role":"assistant","stopReason":"error","content":[]}}`)
	if l.Error != "an error with no message" {
		t.Errorf("error = %q", l.Error)
	}
}

func TestWhatALogKeepsIsBounded(t *testing.T) {
	var l Log
	for i := range maxFailed + 1 {
		id, cmd := fmt.Sprint("c", i), fmt.Sprint("try ", i)
		l = read(l, piCall(i, id, cmd, "x"), piResult(i, id, "boom", true))
	}
	if len(l.Failed) != maxFailed || strings.Contains(l.Failed[0], "try 0") {
		t.Errorf("failed calls kept = %d, first %q", len(l.Failed), l.Failed[0])
	}
	if l = read(l, piCall(60, "long", strings.Repeat("y", 500), "x")); len([]rune(l.Tool)) > 110 || !strings.HasSuffix(l.Tool, "…") {
		t.Errorf("tool = %q", l.Tool)
	}
}

// ask is a send to herr-nilsson and its result: the output ends with the id, when the mail command gave one.
func ask(min int, call, text, out string) []string {
	return []string{piCall(min, call, "~/x/mail.sh send herr-nilsson-r '"+text+"'", ""), piResult(min+1, call, out, false)}
}

func TestAnAnswerClosesOnlyTheQuestionItNames(t *testing.T) {
	two := read(Log{}, append(ask(0, "a", "from spec1-owner: decide: A or B?", "q1"),
		ask(2, "b", "from spec1-owner: decide: C or D?", "herdr: sent\nq2")...)...)
	if !strings.Contains(two.Decide, "A or B?") || !two.DecideAt.Equal(at(1)) {
		t.Fatalf("the oldest open one = %q", two.Decide)
	}
	for _, answer := range []string{
		"from herr-nilsson: decided q1: A, because x",
		"from herr-nilsson: ask the user q1: it is David's to settle",
		"from herr-nilsson: urgent: withdraw q1: #3 is closed",
		"from herr-nilsson: progress: on it\ndecided q1: A, because x",
		"Stop hook feedback:\nfrom herr-nilsson: decided q1: A, because x",
	} {
		l := read(two.clone(), piUser(5, answer))
		if !strings.Contains(l.Decide, "C or D?") || !l.DecideAt.Equal(at(3)) {
			t.Errorf("after %q: %q", answer, l.Decide)
		}
		if l = read(l, piUser(6, "from herr-nilsson: decided q2: C, because y")); l.Decide != "" {
			t.Errorf("after %q and q2's answer: %q", answer, l.Decide)
		}
	}
	// The other way round, both in one mail, and an id that only starts the same.
	if got := read(two.clone(), piUser(5, "from herr-nilsson: decided q2: C, because y")); !strings.Contains(got.Decide, "A or B?") {
		t.Errorf("after q2's answer: %q", got.Decide)
	}
	if got := read(two.clone(), piUser(5, "from herr-nilsson: decided q1: A, because x\n\ndecided q2: C, because y")); got.Decide != "" {
		t.Errorf("both answered: %q", got.Decide)
	}
	if got := read(two.clone(), piUser(5, "from herr-nilsson: decided q12: E, because z")); !strings.Contains(got.Decide, "A or B?") {
		t.Errorf("q12 answered q1: %q", got.Decide)
	}
	// Its own withdrawal closes it, one that was refused does not.
	withdraw := "~/x/mail.sh send herr-nilsson-r 'from spec1-owner: withdraw q1: found it'"
	if got := read(two.clone(), piCall(5, "w", withdraw, ""), piResult(6, "w", "", false)); !strings.Contains(got.Decide, "C or D?") {
		t.Errorf("after its own withdrawal: %q", got.Decide)
	}
	if got := read(two.clone(), piCall(5, "w", withdraw, ""), piResult(6, "w", "mail.sh: not sent: no", true)); !strings.Contains(got.Decide, "A or B?") {
		t.Errorf("after a refused withdrawal: %q", got.Decide)
	}
	// A question held back by unread mail is not asked; the answer comes with the `take` it names.
	held := read(two.clone(), piCall(5, "c", "~/x/mail.sh send herr-nilsson-r 'decide: E?'", ""),
		piResult(6, "c", "mail.sh: not sent: unread mail came first; run this alone and read all it prints, then send again if the question still stands: ~/x/mail.sh take spec1-owner", true))
	if !strings.Contains(held.Decide, "A or B?") {
		t.Errorf("held back, nothing answered yet: %q", held.Decide)
	}
	held = read(held, piCall(6, "t", "~/x/mail.sh take spec1-owner", ""), piResult(6, "t", "from herr-nilsson: decided q1: A, because x\n", false))
	if !strings.Contains(held.Decide, "C or D?") {
		t.Errorf("after the answer it was shown: %q", held.Decide)
	}
	if got := read(held, piUser(7, "from herr-nilsson: decided q2: C, because y")); got.Decide != "" {
		t.Errorf("a held back question counts as asked: %q", got.Decide)
	}
	// A question passed on names its id already.
	passed := read(Log{}, ask(0, "a", "from spec1-owner: decide q7: A or B?", "")...)
	if got := read(passed, piUser(5, "from herr-nilsson: decided q8: x, because y"), piUser(6, "from herr-nilsson: decided q7: A, because x")); passed.Decide == "" || got.Decide != "" {
		t.Errorf("passed on = %q, answered = %q", passed.Decide, got.Decide)
	}
}

func TestOnlyARealSendOpensAQuestion(t *testing.T) {
	// The shape of #493: a session writing its notes, the four kinds listed.
	notes := "cat >notes.md <<'EOF'\n- report to `herr-nilsson-r` with `skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-r 'from spec1-owner: …'` (decide:, waiting:, stuck:, done: only). Review once.\n\ndecide: later\n## State\nEOF"
	for _, cmd := range []string{
		notes,
		`echo "run mail.sh send herr-nilsson-r 'decide: A?'"`,
		"# mail.sh send herr-nilsson-r 'decide: A?'\ntrue",
		"~/x/mail.sh send herr-nilsson-r 'from spec1-owner: done: rules say to send decide: when unsure'",
		"~/x/mail.sh send spec2-owner 'from spec1-owner: decide: A?'",
	} {
		if got := read(Log{}, piCall(0, "a", cmd, ""), piResult(1, "a", "", false)); got.Decide != "" {
			t.Errorf("%q opened %q", cmd, got.Decide)
		}
	}
	for _, out := range []string{"mail.sh: not sent: unread mail came first", "mail.sh: not sent: no\ndone", "agent_blocked"} {
		if got := read(Log{}, ask(0, "a", "decide: A?", out)...); got.Decide != "" {
			t.Errorf("%q: counts as asked", out)
		}
	}
	for _, cmd := range []string{
		"cd /r && S=~/x\n$S/mail.sh send \"$HN\" \"from spec1-owner: decide: A?\" 2>&1",
		"bash ~/x/mail.sh send herr-nilsson-r \\\n  from spec1-owner: urgent: decide: A?",
		"~/x/mail.sh send herr-nilsson-r \"$(cat <<'EOF'\nfrom spec1-owner: decide: A?\nEOF\n)\"",
		"herdr agent prompt herr-nilsson-r 'decide: A?' >/dev/null",
		"~/x/mail.sh send herr-nilsson-r decide:\\ A?",
		"~/x/mail.sh send herr-nilsson-r \"decide: \\\nA?\"",
		"cat >n <<EOF\nx\nEOF\n~/x/mail.sh send herr-nilsson-r 'progress: x\ndecide: A?'",
	} {
		if got := read(Log{}, piCall(0, "a", cmd, ""), piResult(1, "a", "", false)); !strings.Contains(got.Decide, "A?") {
			t.Errorf("%q opened nothing", cmd)
		}
	}
	// Ids are paired with the sends that get one, in order.
	two := "~/x/mail.sh send herr-nilsson-r 'stuck: s'; ~/x/mail.sh send herr-nilsson-r 'decide: A?'"
	l := read(Log{}, piCall(0, "a", two, ""), piResult(1, "a", "q4\nq5", false))
	if got := read(l, piUser(2, "from herr-nilsson: decided q4: x, because y")); got.Decide == "" {
		t.Error("the stuck mail's answer closed the question")
	}
	// A batch asks in each of its items, each with its own id.
	batch := "~/x/mail.sh send herr-nilsson-r 'from spec1-owner: decide: A?\nstuck: s\n- decide: B?'"
	l = read(Log{}, piCall(0, "a", batch, ""), piResult(1, "a", "q4\nq5\nq6", false))
	got := read(l, piUser(2, "from herr-nilsson: decided q6: x, because y"))
	if !strings.Contains(got.Decide, "A?") {
		t.Errorf("after q6's answer: %q", got.Decide)
	}
	if got = read(got, piUser(3, "from herr-nilsson: decided q4: x, because y")); got.Decide != "" {
		t.Errorf("after q4's answer: %q", got.Decide)
	}
}

func TestARefusedMailGetsNoOtherMailsID(t *testing.T) {
	send := func(texts ...string) (cmd string) {
		for _, text := range texts {
			cmd += "~/x/mail.sh send herr-nilsson-r '" + text + "'\n"
		}
		return cmd
	}
	open := func(l Log) (got []string) {
		for _, q := range l.Asked {
			got = append(got, q.ID+" "+q.Text)
		}
		return got
	}
	const no = "mail.sh: not sent: no"
	// What mail.sh prints when the mail for another machine fails there.
	far := func(exit int) string { return fmt.Sprintf("mail.sh: w on my box: not sent (exit %d)", exit) }
	const gone = "mail.sh: not sent: the pane wE:pDW of herr-nilsson-r's mailbox is gone, and no live agent called herr-nilsson-r was found"
	two := send("decide: a", "decide: b")
	for _, c := range []struct {
		cmd, out string
		failed   bool
		want     []string
	}{
		{two, "q5\n" + no, true, []string{"q5 decide: a"}},
		{two, no + "\nq5", false, []string{"q5 decide: b"}},
		{two, "q5\nagent_blocked: herr-nilsson-r has a selection dialog open; not sent\nagent_blocked", true, []string{"q5 decide: a"}},
		{two, "q5", true, []string{"q5 decide: a"}}, // its stderr thrown away
		{send("decide: a", "instruction: stop, because x"), "q5\n" + no, true, []string{"q5 decide: a"}},
		{send("decide: a\ndecide: b", "decide: c"), "q4\nq5\n" + no, true, []string{"q4 decide: a", "q5 decide: b"}},
		// A mail that gets no id was refused too: which line is whose cannot be told, so none is reported.
		{send("decided q1: x", "decide: a", "decide: b"), no + "\nq5\n" + no, true, nil},
		{send("decided q1: x", "decide: a"), no + "\nq5", false, []string{"q5 decide: a"}},
		// A mail to another machine: ssh failed, and only this one says it was not sent.
		{two, far(255) + "\nq5", false, []string{"q5 decide: b"}},
		{two, "q5\n" + far(255), true, []string{"q5 decide: a"}},
		{send("decide: a"), far(255), false, nil},
		// The other machine refused: its line and this one are one outcome.
		{two, no + "\n" + far(4) + "\nq5", false, []string{"q5 decide: b"}},
		{two, "agent_blocked: w has a selection dialog open; not sent\nagent_blocked\n" + far(3) + "\nq5", false, []string{"q5 decide: b"}},
		{two, "agent_blocked\nagent_blocked: w has a selection dialog open; not sent\n" + far(3) + "\nq5", false, []string{"q5 decide: b"}},
		{two, gone + "\n" + far(6) + "\nq5", false, []string{"q5 decide: b"}},
		// The receiver's mailbox here is dead and nobody has its name.
		{two, "q5\n" + gone, true, []string{"q5 decide: a"}},
		// A refusal here, then another mail's ssh failure: two outcomes.
		{send("decide: a", "decide: b", "decide: c"), no + "\n" + far(255) + "\nq5", false, []string{"q5 decide: c"}},
	} {
		l := read(Log{}, piCall(0, "a", c.cmd, ""), piResult(1, "a", c.out, c.failed))
		if got := open(l); !slices.Equal(got, c.want) {
			t.Errorf("%q printing %q: open %q, want %q", c.cmd, c.out, got, c.want)
		}
	}
}

func TestAQuestionWithoutAnIdClosesAsBefore(t *testing.T) {
	old := read(Log{}, ask(0, "a", "from spec1-owner: decide: A?", "")...)
	if got := read(old.clone(), piUser(2, "from herr-nilsson: decided: A, because x")); got.Decide != "" {
		t.Errorf("still open: %q", got.Decide)
	}
	// A herr-nilsson on the old rules answers the only question without its id.
	one := read(Log{}, ask(0, "a", "decide: A?", "q1")...)
	if got := read(one, piUser(2, "from herr-nilsson: decided: A, because x")); got.Decide != "" {
		t.Errorf("the only one, still open: %q", got.Decide)
	}
	// With another open it says nothing about the one that has an id.
	both := read(old, ask(3, "b", "decide: B?", "q2")...)
	if got := read(both, piUser(5, "from herr-nilsson: decided: A, because x")); !strings.Contains(got.Decide, "B?") {
		t.Errorf("after the answer without id: %q", got.Decide)
	}
}

func TestOnlySoManyOpenQuestionsAreRemembered(t *testing.T) {
	var l Log
	for i := range maxAsked + 1 {
		l = read(l, ask(i, fmt.Sprint("c", i), fmt.Sprintf("decide: n%d?", i), fmt.Sprint("q", i+1))...)
	}
	if len(l.Asked) != maxAsked || l.Decide != "decide: n1?" {
		t.Errorf("kept %d, the oldest %q", len(l.Asked), l.Decide)
	}
}

func TestTheReadyGatesQuestionIsKnownByItsID(t *testing.T) {
	l := read(Log{}, ask(0, "a", "decide: A?", "q1")...)
	l = read(l, piCall(2, "b", "~/x/ready-gate.sh 12", ""), piResult(3, "b", "decide #12: asked herr-nilsson-r as q2 (mode none); wait for the yes, nothing was queued", true))
	l = read(l, piUser(4, "from herr-nilsson: decided q1: A, because x"))
	if !strings.Contains(l.Decide, "merge #12?") {
		t.Fatalf("open = %q", l.Decide)
	}
	if got := read(l, piUser(5, "from herr-nilsson: decided q2: yes, because x")); got.Decide != "" {
		t.Errorf("still open: %q", got.Decide)
	}
}

// piStarted is pi's result of a call that started work in the background.
func piStarted(min int, id, tool, text, details string) string {
	return fmt.Sprintf(`{"type":"message","timestamp":%q,"message":{"role":"toolResult","toolCallId":%q,"toolName":%q,"isError":false,"content":[{"type":"text","text":%q}],"details":%s}}`, ts(min), id, tool, text, details)
}

func TestAWorkflowRunsUntilItReports(t *testing.T) {
	l := read(Log{}, piStarted(1, "a", "SubagentWorkflow", "Workflow \"review-all\" started in the background.\nTask ID: wf_0a1b2c\nScript: /tmp/x/wf_0a1b2c.workflow.js\n", `{"taskId":"wf_0a1b2c"}`))
	if !l.OwnWork(at(27)) {
		t.Fatalf("a running workflow is no own work: %+v", l.Jobs)
	}
	done := `{"type":"custom_message","customType":"subagent-notification","timestamp":"` + ts(30) + `","content":"<task-notification>\n<task-id>wf_0a1b2c</task-id>"}`
	if got := read(l, done); got.OwnWork(at(31)) {
		t.Errorf("still running after its notification: %+v", got.Jobs)
	}
}

// A result it fetched sends no notification.
func TestAResultTheSessionFetchedIsNotWaitedFor(t *testing.T) {
	bg := piStarted(1, "a", "Agent", "Agent started in background.", `{"status":"background","agentId":"3e8d-1"}`)
	fetch := func(status string) []string {
		return []string{
			fmt.Sprintf(`{"type":"message","timestamp":%q,"message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","id":"g","name":"get_subagent_result","arguments":{"agent_id":"3e8d-1"}}]}}`, ts(5)),
			piResult(6, "g", "Agent: 3e8d-1\nType: Implementer | Status: "+status+" | Tool uses: 3\n", false),
		}
	}
	if got := read(read(Log{}, bg), fetch("running")...); !got.OwnWork(at(7)) {
		t.Errorf("a running one was dropped: %+v", got.Jobs)
	}
	if got := read(read(Log{}, bg), fetch("completed")...); len(got.Jobs) != 0 {
		t.Errorf("a fetched one is still waited for: %+v", got.Jobs)
	}
}

func TestWhatASessionWaitsForIsNamedWithItsSubagentsSilence(t *testing.T) {
	if got := (Log{}).Waits(at(90)); got != "" {
		t.Errorf("nothing started: %q", got)
	}
	l := read(Log{}, piStarted(1, "a", "Agent", "Agent started in background.", `{"status":"background","agentId":"3e8d-1"}`))
	l.ChildAt = at(20)
	want := "; no report from 3e8d-1 (started 89 min ago), its subagents silent for 70 min"
	if got := l.Waits(at(90)); got != want {
		t.Errorf("waits = %q, want %q", got, want)
	}
}

// A mail must not drop a long foreground subagent that still writes.
func TestInputKeepsAForegroundSubagentThatStillWrites(t *testing.T) {
	l := read(Log{}, `{"type":"assistant","timestamp":"`+ts(0)+`","message":{"role":"assistant","content":[{"type":"tool_use","id":"z","name":"Task","input":{"prompt":"x"}}]}}`)
	l.ChildAt = at(80)
	if got := read(l, piUser(90, "from ci-watch: PR #4 green")); !got.OwnWork(at(91)) {
		t.Errorf("dropped while it writes: %+v", got.Calls)
	}
	l.ChildAt = at(10)
	if got := read(l, piUser(90, "go on")); len(got.Calls) != 0 {
		t.Errorf("a silent one is still waited for: %+v", got.Calls)
	}
}

// A session may have several PRs open: the gate's word on one does not undo its
// word on another. A state saved with one outcome still loads.
func TestTheReadyGatesOutcomeIsKeptPerPR(t *testing.T) {
	gate := "~/x/ready-gate.sh 12"
	l := read(Log{}, piCall(0, "a", gate, ""), piResult(1, "a", "held #42: hold: infra; nothing was queued\n", true),
		piCall(2, "b", gate, ""), piResult(3, "b", "queued #43: CI green\n", false))
	if !l.Held(42) || l.Held(43) {
		t.Errorf("gates = %+v", l.Gates)
	}
	var old Log
	if err := json.Unmarshal([]byte(`{"gate":"held","gate_pr":42}`), &old); err != nil || !old.Held(42) || old.Held(43) {
		t.Fatalf("old shape: %v %+v", err, old)
	}
	if got := read(old, piCall(0, "a", gate, ""), piResult(1, "a", "queued #42: CI green\n", false)); got.Held(42) {
		t.Errorf("held after it was queued: %+v", got)
	}
}

func TestWithdrawAllClosesEveryQuestion(t *testing.T) {
	two := read(Log{}, append(ask(0, "a", "from spec1-owner: decide: A or B?", "q1"),
		ask(2, "b", "from spec1-owner: decide: C or D?", "q2")...)...)
	mail := "from dispatcher: urgent: withdraw all: #1 was closed as not planned\ninstruction: stop all work on #1"
	if got := read(two.clone(), piUser(5, mail)); got.Decide != "" || len(got.Asked) != 0 {
		t.Errorf("after withdraw all: %q, %d open", got.Decide, len(got.Asked))
	}
	if got := read(two.clone(), piUser(5, "from herr-nilsson: instruction: never send withdraw all: yourself")); len(got.Asked) != 2 {
		t.Errorf("a mention closed questions: %d open", len(got.Asked))
	}
}
