/**
 * herr-nilsson's dispatcher and the daily Priority card on a throwaway Gitea (ticket #597): dispatch.sh, one round at a
 * time, and the card's own command, run as their callers run them. herdr and the retro script are fakes; state and the
 * machine file are the test's own.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

const SKILL = fileURLToPath(new URL("../skills/pibbi/herr-nilsson", import.meta.url));
const NILSSON = "herr-nilsson-day";

describe("herr-nilsson's dispatcher on Gitea", { skip: noDocker, timeout: 10 * 60_000 }, () => {
	let gitea: Gitea;
	let dir: string;
	let own: string;
	let env: NodeJS.ProcessEnv;
	/** The repository's name as the stores write it, and as a file name. */
	let name: string;
	let key: string;
	const issues: Record<string, number> = {};

	const run = (command: string, args: string[], more: NodeJS.ProcessEnv = {}) => spawnSync(command, args, { cwd: dir, env: { ...env, ...more }, input: "", encoding: "utf8", timeout: 120_000 });
	function ok(command: string, args: string[], more?: NodeJS.ProcessEnv): string {
		const done = run(command, args, more);
		assert.equal(done.status, 0, `${command} ${args.join(" ")}: ${done.stdout}${done.stderr}`);
		return done.stdout.trim();
	}
	const forge = (...args: string[]) => ok("forge", args);
	const file = (kind: string) => path.join(own, "agent/herr-nilsson", `${key}.${kind}.json`);
	const read = (kind: string) => JSON.parse(fs.readFileSync(file(kind), "utf8"));
	const calls = () => fs.readFileSync(path.join(own, "herdr.log"), "utf8");
	const started = () => [...calls().matchAll(/^agent start (\S+)/gm)].map((m) => m[1]);
	const dispatch = (args: string[], time = "08:00") =>
		run("bash", [path.join(SKILL, "dispatch.sh"), ...args], { DISPATCH_NOW: String(Date.parse(`2026-12-22T${time}:00Z`) / 1000) });
	const round = (time?: string) => dispatch(["--notify", NILSSON, "--decisions", file("decisions"), "--sessions", file("sessions"), "--once"], time);

	before(async () => {
		gitea = await startGitea();
		dir = await gitea.repo("day");
		name = `${new URL(gitea.url).host}/tester/day`;
		key = name.replaceAll("/", "_");
		own = tmpDir("dispatch-gitea-");
		for (const d of ["bin", "agent/herr-nilsson", "state/herr-nilsson/dispatch", ...["new", "tmp", "cur"].map((d) => `state/herr-nilsson/mail/${NILSSON}/${d}`)])
			fs.mkdirSync(path.join(own, d), { recursive: true });
		fs.writeFileSync(path.join(own, `state/herr-nilsson/mail/${NILSSON}/pane`), "w1:p1\n");
		fs.writeFileSync(
			path.join(own, "bin/herdr"),
			`#!/usr/bin/env bash
case "$1 $2" in
  "agent list") echo '{"result":{"agents":[{"name":"${NILSSON}","agent":"pi","workspace_id":"w1","tab_id":"w1:t1","pane_id":"w1:p1"}]}}' ;;
  "pane get") echo '{"result":{"pane":{"tab_id":"w1:t1"}}}' ;;
  "pane list") echo '{"result":{"panes":[{"pane_id":"w1:p2","tab_id":"w1:t2","label":"tingfinn"}]}}' ;;
  "pane process-info") echo "{\\"result\\":{\\"process_info\\":{\\"foreground_processes\\":[{\\"argv\\":[\\"tingfinn\\",\\"--decisions\\",\\"$(cat "${own}/board")\\"]}]}}}" ;;
  "tab list") echo '{"result":{"tabs":[{"tab_id":"w1:t1","label":"${NILSSON}"}]}}' ;;
  "tab create") n=9; until mkdir "${own}/pane-$n" 2>/dev/null; do n=$((n + 1)); done
    echo "{\\"result\\":{\\"tab\\":{\\"tab_id\\":\\"w1:t$n\\"},\\"root_pane\\":{\\"pane_id\\":\\"w1:p$n\\"}}}" ;;
  "agent start") printf '%s\\n' "$*" >>"${own}/herdr.log"; rm -f "${own}/prompted-$3"; echo "$3" >"${own}/pane-\${7#w1:p}/name" ;;
  "agent get") name=$(cat "${own}/pane-\${3#w1:p}/name" 2>/dev/null) || exit 1
    status=idle; [ -f "${own}/prompted-$name" ] && status=working
    echo "{\\"result\\":{\\"agent\\":{\\"agent\\":\\"pi\\",\\"name\\":\\"$name\\",\\"agent_status\\":\\"$status\\"}}}" ;;
  "agent prompt") touch "${own}/prompted-$3"; printf '%s\\n' "$*" >>"${own}/herdr.log" ;;
esac
`,
			{ mode: 0o755 },
		);
		fs.writeFileSync(path.join(own, "retro.sh"), "#!/bin/sh\necho none\n", { mode: 0o755 });
		fs.writeFileSync(path.join(own, "machine.json"), JSON.stringify({ spec: 3, agent: 8, heavy: 1, unfinishedSpecs: 20 }));
		env = {
			...gitea.env,
			PATH: `${path.join(own, "bin")}${path.delimiter}${gitea.env.PATH}`,
			XDG_STATE_HOME: path.join(own, "state"),
			PI_CODING_AGENT_DIR: path.join(own, "agent"),
			SLOTS_MACHINE_FILE: path.join(own, "machine.json"),
			SLOTS_HEAVY_DIR: path.join(own, "heavy"),
			DISPATCH_RETRO: path.join(own, "retro.sh"),
			HERDR_PANE_ID: "",
			TZ: "UTC",
		};

		for (const label of ["ready-for-agent", "on-hold", "priority:high", "priority:low"]) forge("label", "create", label);
		const create = (title: string, ...more: string[]) => Number(forge("issue", "create", "--title", title, "--body", "b", "--label", "ready-for-agent", ...more).split("/").at(-1));
		const high = ["--label", "priority:high"];
		issues.free = create("free ticket", ...high);
		issues.blocked = create("blocked ticket", ...high, "--blocked-by", `${issues.free}`);
		issues.held = create("held ticket", ...high, "--label", "on-hold");
		issues.done = create("done ticket", ...high);
		issues.spec = create("a spec", "--label", "priority:low");
		issues.part = create("a part of it", "--parent", `${issues.spec}`);
		issues.unranked = create("unranked ticket");
		// No proposal of the spec nobody approved: the last one keeps the next back.
		fs.writeFileSync(path.join(own, `state/herr-nilsson/dispatch/${key}.proposal.json`), '{"opened":"2999-01-01T00:00:00.000Z","issue":999}');
	});
	after(() => gitea?.stop());

	test("given two ready tickets, one blocked, when dispatch runs, then only the free one is handed out", async () => {
		// The first round of a dispatcher takes the approvals into use: nothing runs yet, so nothing is approved.
		assert.equal(round().status, 0);
		const refused = dispatch(["--approve", `${issues.part}`]);
		assert.match(refused.stderr, new RegExp(`#${issues.part} is a ticket of #${issues.spec}: approve #${issues.spec}`));
		const yes = dispatch(["--approve", `${issues.free}`, `${issues.blocked}`, `${issues.held}`, `${issues.done}`]);
		assert.equal(yes.status, 0, yes.stderr);
		// The last one's work is merged since the yes; the issue is still open.
		await gitea.api("POST", `/repos/tester/day/contents/done.txt`, { content: "eAo=", message: "done", new_branch: `spec/${issues.done}-done` });
		const pr = forge("pr", "create", "--base", "main", "--head", `spec/${issues.done}-done`, "--title", "feat: done", "--body", "b").split("/").at(-1)!;
		forge("pr", "merge", pr, "--squash");

		const listed = dispatch(["--list"]);
		assert.equal(listed.status, 0, listed.stderr);
		assert.match(listed.stdout, new RegExp(`Approved, in the order [^\\n]*${name}[^\\n]*\\n 1\\. #${issues.free} free ticket`));
		assert.doesNotMatch(listed.stdout.split("Waiting for")[0], new RegExp(`#${issues.done} `));

		const first = round();
		assert.equal(first.status, 0, first.stdout + first.stderr);
		assert.deepEqual(started(), [`spec${issues.free}-owner`]);
		assert.deepEqual([read("sessions").repo, read("sessions").kids.map((k: any) => k.issue)], [name, [issues.free]]);
		assert.doesNotMatch(first.stdout, /project board|could not/);
		// --list finds the sessions file by itself, under the name the board gave it.
		assert.doesNotMatch(dispatch(["--list"]).stdout, new RegExp(`#${issues.free} free ticket`));

		// Its session is gone, as the fake herdr never lists it: restarted while the issue is open, dropped once closed.
		assert.equal(round().status, 0);
		assert.deepEqual(started(), [`spec${issues.free}-owner`, `spec${issues.free}-owner`]);
		forge("issue", "close", `${issues.free}`);
		assert.equal(round().status, 0);
		// What it blocked is free now, and the finished one's session is gone.
		assert.deepEqual(read("sessions").kids.map((k: any) => k.issue), [issues.blocked]);
		assert.equal(started().at(-1), `spec${issues.blocked}-owner`);
	});

	test("a session of another repo on Gitea gets its spec PR read there", async () => {
		const other = await gitea.repo("other");
		const there = `${new URL(gitea.url).host}/tester/other`;
		ok("forge", ["label", "create", "ready-for-agent", "-R", there]);
		ok("forge", ["issue", "create", "-R", there, "--title", "elsewhere", "--body", "b"]);
		await gitea.api("POST", "/repos/tester/other/contents/x.txt", { content: "eAo=", message: "x", new_branch: "spec/1-elsewhere" });
		assert.ok(other);
		const pr = ok("forge", ["pr", "create", "-R", there, "--base", "main", "--head", "spec/1-elsewhere", "--title", "feat: x", "--body", "b"]).split("/").at(-1)!;
		const sessions = read("sessions");
		sessions.kids.push({ name: "spec1-owner", role: "implementation", repo: there, issue: 1, state: "working" });
		fs.writeFileSync(file("sessions"), JSON.stringify(sessions));

		const done = round();
		assert.equal(done.status, 0, done.stdout + done.stderr);
		assert.doesNotMatch(done.stdout, /could not read/);
		const kid = read("sessions").kids.find((k: any) => k.repo === there);
		assert.deepEqual([kid.pr, kid.branch], [Number(pr), "spec/1-elsewhere"]);
	});

	test("a session of a GitHub repo, from a dispatcher in a Gitea checkout, gets its issue read on GitHub", () => {
		fs.writeFileSync(
			path.join(own, "bin/gh"),
			`#!/bin/sh
echo "$*" >>"${own}/gh.log"
case "$*" in
  *issues/7*) echo '{"state":"closed","labels":[]}' ;;
  *) echo '[]' ;;
esac
`,
			{ mode: 0o755 },
		);
		const sessions = read("sessions");
		sessions.kids.push({ name: "spec7-owner", role: "implementation", repo: "someone/thing", issue: 7, state: "working" });
		fs.writeFileSync(file("sessions"), JSON.stringify(sessions));

		const done = round();
		assert.equal(done.status, 0, done.stdout + done.stderr);
		assert.doesNotMatch(done.stdout, /could not read/);
		// Closed there, so its gone session is dropped.
		assert.ok(!read("sessions").kids.some((k: any) => k.repo === "someone/thing"), fs.readFileSync(path.join(own, "gh.log"), "utf8"));
	});

	test("starting a board finds the one already watching this Gitea repo's files", () => {
		fs.writeFileSync(path.join(own, "board"), file("decisions"));
		const done = run("bash", [path.join(SKILL, "board-up.sh"), "w1:p1"]);
		assert.deepEqual([done.status, done.stdout + done.stderr], [0, ""]);
	});

	test("given forge cannot name the repo's files, then --list fails rather than list running work as not started", () => {
		const broken = tmpDir("dispatch-no-key-");
		fs.writeFileSync(path.join(broken, "node"), `#!/bin/sh\ncase "$*" in *"forge.mjs repo key"*) exit 1 ;; esac\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
		const listed = run("bash", [path.join(SKILL, "dispatch.sh"), "--list"], { PATH: `${broken}${path.delimiter}${env.PATH}` });
		assert.deepEqual([listed.status, listed.stdout], [1, ""], listed.stderr);
	});

	test("given unreadable issues, then they are read only once the Priority card is due, the failure is logged and no card is asked for", async () => {
		await gitea.api("PATCH", "/repos/tester/day", { has_issues: false });
		try {
			const early = round("08:00");
			assert.equal(early.status, 0, early.stdout + early.stderr);
			assert.doesNotMatch(early.stdout + early.stderr, /could not read the open issues/);
			const due = round("10:30");
			assert.equal(due.status, 0, due.stdout + due.stderr);
			assert.match(due.stderr, /could not read the open issues/);
			assert.ok(!fs.existsSync(file("priority-card")));
			assert.ok(!started().includes("ask-priorities-day"));
		} finally {
			await gitea.api("PATCH", "/repos/tester/day", { has_issues: true });
		}
	});

	test("given a new Priority from the card, when it is saved, then the issue has that one Priority", () => {
		const done = round("10:30");
		assert.equal(done.status, 0, done.stdout + done.stderr);
		assert.equal(started().at(-1), "ask-priorities-day");
		const card = read("priority-card");
		assert.deepEqual(card.field, { name: "Priority", options: [{ name: "High" }, { name: "Low" }] });
		assert.deepEqual(card.issues.map((i: any) => [i.number, i.title, i.parent]), [[issues.unranked, "unranked ticket", null]]);

		const text = fs.readFileSync(path.join(SKILL, "priority-card.md"), "utf8");
		const command = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).find((block) => block.includes("--add-label"))!;
		ok("bash", ["-ec", command.replaceAll("<n>", `${issues.unranked}`).replaceAll("<value>", "high")]);
		const labels = JSON.parse(forge("issue", "view", `${issues.unranked}`, "--json", "labels")).labels.map((l: any) => l.name);
		assert.deepEqual(labels.sort(), ["priority:high", "ready-for-agent"]);
	});

	test("given a repo with no priority labels, then no Priority card is asked for", async () => {
		for (const label of await gitea.api<{ id: number; name: string }[]>("GET", "/repos/tester/day/labels"))
			if (label.name.startsWith("priority:")) await gitea.api("DELETE", `/repos/tester/day/labels/${label.id}`);
		fs.rmSync(file("priority-card"));
		const cards = () => started().filter((n) => n.startsWith("ask-")).length;
		const before = cards();
		const done = round("10:30");
		assert.equal(done.status, 0, done.stdout + done.stderr);
		assert.doesNotMatch(done.stdout + done.stderr, /could not read the open issues/);
		assert.ok(!fs.existsSync(file("priority-card")));
		assert.equal(cards(), before);
	});
});
