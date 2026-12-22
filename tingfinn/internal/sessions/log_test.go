package sessions

import (
	"encoding/json"
	"fmt"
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
	if l.Gate != "held" || l.GatePR != 12 {
		t.Errorf("held = %+v", l)
	}
	l = read(l, piCall(2, "b", gate, ""), piResult(3, "b", "decide #12: asked herr-nilsson-r (mode none); wait for the yes, nothing was queued", true))
	if l.Gate != "decide" || !strings.Contains(l.Decide, "merge #12?") {
		t.Errorf("decide = %+v", l)
	}
	l = read(l, piCall(4, "c", gate+" --yes", ""), piResult(5, "c", "queued #12: auto-merge on; the merge train lands it", false))
	if l.Gate != "queued" || l.Decide != "" {
		t.Errorf("queued = %+v", l)
	}
	l = read(l, piCall(9, "w", gate, ""), piResult(10, "w", "waiting #12: after #9 (shares a.go); nothing was queued", true))
	if l.Gate != "waiting" || l.GatePR != 12 {
		t.Errorf("waiting = %+v", l)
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
