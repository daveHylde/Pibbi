import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { isAgentMail } from "../scripts/agent-mail.ts";

const HERR = "skills/pibbi/herr-nilsson";

// [sender's file, the opening as the file writes it, the prompt the receiver sees]
const SENDERS: [string, string, string][] = [
	[`${HERR}/mail.sh`, "herdr agent prompt", "from kid: done: it"],
	[`${HERR}/dispatch.sh`, '"from dispatcher: $*"', "from dispatcher: no spec can start"],
	[`${HERR}/dispatch.sh`, "'/implement-spec %s — %s'", "/implement-spec 437 — started by the dispatcher for x: go"],
	[`${HERR}/dispatch.sh`, "Proposal for spec #$1, ask first: read", "Proposal for spec #437, ask first: read /a/proposal-card.md and follow it"],
	[`${HERR}/dispatch.sh`, "Run $mail claim $card_agent, your inbox.", "Run /a/mail.sh claim ask-priorities-pibbi, your inbox. Then"],
	[`${HERR}/dispatch.sh`, "Run $mail claim $retro_agent, your inbox.", "Run /a/mail.sh claim ask-retro-pibbi, your inbox. Then"],
	[`${HERR}/work.md`, "Run <mail> claim ask-<slug>, your inbox.", "Run /a/mail.sh claim ask-x, your inbox. Why?"],
	[`${HERR}/work.md`, "/skill:grill-with-docs <", "/skill:grill-with-docs slots — then /to-spec. When done, report to herr-nilsson-pibbi via"],
	[`${HERR}/work.md`, "/skill:research <", "/skill:research is X worth doing?\nOr Y? — first run /a/mail.sh claim research-x, your inbox."],
	[`${HERR}/SKILL.md`, '"bg: <step> exit $?, log <log>"', "bg: tests exit 0, log /tmp/x.log"],
	[`${HERR}/mail.md`, "Every mail you send a session starts `from herr-nilsson: `", "from herr-nilsson: carry on"],
	["tingfinn/internal/dash/field.go", "(board message %d from the user; answer on the board:", "why is it slow?\n\n(board message 4 from the user; answer on the board: tingfinn reply --id 4)"],
	[`${HERR}/takeover.sh`, "From $me: $old is retired", "From herr-nilsson-pibbi: herr-nilsson is retired; from now on"],
	[`${HERR}/mail.md`, "From herr-nilsson-<repo>: you now report", "From herr-nilsson-pibbi: you now report to it"],
	[`${HERR}/ci-watch.sh`, 'msg="ci #$pr: green"', "ci #12: green"],
	["skills/pibbi/merge-train/merge-train.sh", '"from merge-train ($repo): $2"', "from merge-train (Pibbi): merged #3"],
	["tingfinn/internal/dash/ledger.go", '"from tingfinn: "', "from tingfinn: hello"],
	["tingfinn/internal/dash/actions.go", '"user answers ▶ %s: %s"', "user answers ▶ ask: yes"],
	["tingfinn/internal/dash/actions.go", '"user: pulled #%d', "user: pulled #3 off the train"],
	["tingfinn/internal/dash/field.go", '"user about "', "user about #3\n\nwhy?"],
];

test("every sender's prompt is told apart from the user's typing", () => {
	for (const [file, written, prompt] of SENDERS) {
		assert.ok(readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes(written), `${file} no longer writes ${written}: update this list and AGENT_MAIL`);
		assert.ok(isAgentMail(prompt), prompt);
	}
});

test("what a user types is not agent mail", () => {
	for (const text of ["fix the bug", "from now on, use tabs", "/implement-spec 437", "Run the tests", "/skill:grill-with-docs slots", "/skill:research slots", "bg: what is it?", "user error in the log: why?", "Proposal for spec #437: drop it"])
		assert.equal(isAgentMail(text), false, text);
});
