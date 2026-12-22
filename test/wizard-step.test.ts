import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pty, shellQuote } from "./pty.ts";
import { tmpDir } from "./sandbox.ts";

const STEP = fileURLToPath(new URL("../extensions/wizard/step.sh", import.meta.url));

/** A real bash run of the step helper against a temp state directory. */
function run(id: string, command: string) {
	const dir = tmpDir("wizard-step-");
	const r = spawnSync("bash", [STEP, dir, id, command], { encoding: "utf8" });
	return { dir, r, log: readFileSync(join(dir, "stage.log"), "utf8") };
}

test("a passing step: output and a timestamped header and footer in the stage log, exit 0 in the done marker", () => {
	const { dir, r, log } = run("1", "echo hello");
	assert.equal(r.status, 0);
	assert.match(r.stdout, /hello/);
	assert.match(log, /=== step 1 start \d{4}-\d\d-\d\dT[\d:]+.*\n\$ echo hello\n/);
	assert.match(log, /\nhello\n/);
	assert.match(log, /=== step 1 end \d{4}-\d\d-\d\dT[\d:]+.* exit 0 ===\n$/);
	assert.equal(readFileSync(join(dir, "steps", "1.done"), "utf8").trim(), "0");
});

test("a failing step: its exit code and stderr are in the log and the marker, and the helper exits 0", () => {
	const { dir, r, log } = run("2", "echo out; echo oops >&2; exit 3");
	assert.equal(r.status, 0);
	assert.match(log, /\nout\n/);
	assert.match(log, /\noops\n/);
	assert.match(log, / exit 3 ===\n$/);
	assert.equal(readFileSync(join(dir, "steps", "2.done"), "utf8").trim(), "3");
});

test("the step no longer counts as running once its done marker appears", () => {
	const dir = tmpDir("wizard-step-");
	const bin = tmpDir("wizard-bin-");
	// `mv` puts the marker in place: note what `running` says at that moment
	writeFileSync(join(bin, "mv"), `#!/bin/sh\n[ -e ${shellQuote(join(dir, "running"))} ] && echo STILL-RUNNING\nexec ${"$"}(PATH=${"$"}{PATH#*:} command -v mv) "$@"\n`, { mode: 0o755 });
	const r = spawnSync("bash", [STEP, dir, "5", "echo hello"], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
	assert.doesNotMatch(r.stdout, /STILL-RUNNING/);
	assert.equal(readFileSync(join(dir, "steps", "5.done"), "utf8").trim(), "0");
	assert.equal(existsSync(join(dir, "running")), false);
});

test("a rerun clears the old marker while it runs and appends to the same log", () => {
	const { dir } = run("4", "echo first");
	const r = spawnSync("bash", [STEP, dir, "4", `cat ${dir}/steps/4.done 2>/dev/null || echo no-marker`], { encoding: "utf8" });
	assert.match(r.stdout, /no-marker/);
	const log = readFileSync(join(dir, "stage.log"), "utf8");
	assert.match(log, /first/);
	assert.equal(log.match(/=== step 4 start/g)?.length, 2);
});

// Obviously fake: nothing here is or looks like a real credential.
const FAKE = "FAKE-not-a-secret $HOME 'q' 0000";
const TOKEN = "FAKE-token-not-real-0000";

const tmp = () => tmpDir("wizard-step-");

/** The step helper on a pty, followed by the terminal's echo state. */
function helper(dir: string, ...args: string[]) {
	const inner = `trap : INT; bash ${[STEP, dir, ...args].map(shellQuote).join(" ")}; stty -a | tr ' ' '\\n' | grep -x -- '-\\?echo'`;
	return pty(`bash -c ${shellQuote(inner)}`);
}

/** Every file under `dir`, read into one string. */
const everything = (dir: string): string =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.filter((f) => statSync(join(dir, f)).isFile())
		.map((f) => readFileSync(join(dir, f), "utf8"))
		.join("\n");

const marker = (dir: string, id: string) => readFileSync(join(dir, "steps", `${id}.done`), "utf8").trim();
const logOf = (dir: string) => readFileSync(join(dir, "stage.log"), "utf8");

for (const [answer, code] of [["done", "0"], ["fail", "1"]] as const) {
	test(`a human-action step shows the instruction, waits, and logs the answer ${answer}`, async () => {
		const dir = tmp();
		const t = helper(dir, "h", "--human", "Touch the fake key");
		await t.waitFor(/done or fail: /);
		assert.match(t.screen(), /Touch the fake key/);
		assert.equal(existsSync(join(dir, "steps", "h.done")), false);
		t.send("maybe\r");
		await t.waitFor(/done or fail: [\s\S]*done or fail: /);
		t.send(`${answer}\r`);
		await t.done;
		assert.equal(marker(dir, "h"), code);
		assert.match(logOf(dir), new RegExp(`=== step h start .*\n\\$ --human Touch the fake key\nanswer: ${answer}\n`));
		assert.match(logOf(dir), new RegExp(` exit ${code} ===\n$`));
		assert.doesNotMatch(logOf(dir), /maybe/);
	});
}

/** Runs a secret step, pasting `value` at its prompt. */
async function secret(dir: string, name: string, sink: string, value: string) {
	const t = helper(dir, "s", "--secret", name, "--to", sink);
	await t.waitFor(/no echo\): /);
	t.send(`${value}\r`);
	await t.done;
	return t.screen();
}

test("a secret step feeds the value to the sink's stdin and shows only name, length and exit code, even if the sink prints it back", async () => {
	const dir = tmp();
	const out = tmp();
	// looks for the value in memory: the environment and other processes' arguments are never written anywhere
	const sink = `v=$(cat); echo "$v"; echo "$v" >&2; printf %s "$v" | sha256sum >${out}/sum
		seen() { case $2 in *"\${v%% *}"*) echo "$1: leaked" ;; *) echo "$1: clean" ;; esac >>${out}/seen; }
		seen env "$(env)"; seen ps "$(ps -ww -e -o args=)"; seen control "$v"`;
	const screen = await secret(dir, "API_TOKEN", sink, FAKE);
	assert.equal(marker(dir, "s"), "0");
	assert.equal(readFileSync(join(out, "sum"), "utf8"), spawnSync("sha256sum", { input: FAKE, encoding: "utf8" }).stdout);
	assert.equal(readFileSync(join(out, "seen"), "utf8"), "env: clean\nps: clean\ncontrol: leaked\n");
	assert.match(logOf(dir), new RegExp(`\nreceived API_TOKEN, ${FAKE.length} chars, sink exit 0\n`));
	assert.match(screen, new RegExp(`received API_TOKEN, ${FAKE.length} chars, sink exit 0`));
	for (const seen of [screen, everything(dir), everything(out)]) assert.doesNotMatch(seen, /FAKE-not-a-secret/);
	assert.match(screen, /\necho\r?\n/);
});

test("a failing sink's exit code is reported and nothing it printed is kept", async () => {
	const dir = tmp();
	const screen = await secret(dir, "gh-token", "cat >&2; exit 7", TOKEN);
	assert.equal(marker(dir, "s"), "7");
	assert.match(logOf(dir), /received gh-token, 24 chars, sink exit 7/);
	for (const seen of [screen, everything(dir)]) assert.doesNotMatch(seen, /FAKE-token/);
});

test("an env-file sink is created 0600", async () => {
	const dir = tmp();
	const file = join(tmp(), "new.env");
	const screen = await secret(dir, "API_TOKEN", `env:${file}`, TOKEN);
	assert.equal(readFileSync(file, "utf8"), `API_TOKEN=${TOKEN}\n`);
	assert.equal(statSync(file).mode & 0o777, 0o600);
	for (const seen of [screen, everything(dir)]) assert.doesNotMatch(seen, /FAKE-token/);
});

test("an env-file sink keeps the file's other entries, replaces its own and ends 0600 with no other file beside it", async () => {
	const dir = tmp();
	const out = tmp();
	const file = join(out, "old.env");
	writeFileSync(file, "# kept\nA=1\nexport API_TOKEN=old\nB='two words'");
	chmodSync(file, 0o644);
	await secret(dir, "API_TOKEN", `env:${file}`, TOKEN);
	assert.equal(readFileSync(file, "utf8"), `# kept\nA=1\nexport API_TOKEN=${TOKEN}\nB='two words'\n`);
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.deepEqual(readdirSync(out), ["old.env"]);
});

test("an env-file value a shell would expand is single-quoted, and sourcing gives it back", async () => {
	const file = join(tmp(), "q.env");
	await secret(tmp(), "PW", `env:${file}`, "FAKE $HOME ; x");
	assert.equal(readFileSync(file, "utf8"), "PW='FAKE $HOME ; x'\n");
});

test("a value the env file cannot hold, or a name that is no variable, leaves the file alone", async () => {
	const file = join(tmp(), "n.env");
	writeFileSync(file, "A=1\n");
	for (const [name, value] of [["PW", FAKE], ["not-a-var", TOKEN]]) {
		const dir = tmp();
		const screen = await secret(dir, name, `env:${file}`, value);
		assert.equal(marker(dir, "s"), "1");
		assert.equal(readFileSync(file, "utf8"), "A=1\n");
		assert.doesNotMatch(screen + everything(dir), /FAKE-/);
	}
});

for (const [what, paste] of [["an empty value", ""], ["a paste of several lines", "FAKE-line-1\rFAKE-line-2\rFAKE-tail"], ["a line too long for the terminal", `FAKE-${"x".repeat(5000)}`]] as const) {
	test(`${what} is not stored, and nothing of it reaches the sink, the log or the shell`, async () => {
		const dir = tmp();
		const out = join(tmp(), "ran");
		const screen = await secret(dir, "T", `touch ${out}`, paste);
		assert.equal(marker(dir, "s"), "1");
		assert.equal(existsSync(out), false);
		assert.match(logOf(dir), /secret T not stored: /);
		assert.doesNotMatch(screen + everything(dir), /FAKE-/);
		assert.match(screen, /\necho\r?\n/);
	});
}

test("interrupting the no-echo prompt restores echo and ends the step", async () => {
	const dir = tmp();
	const t = helper(dir, "s", "--secret", "T", "--to", "cat");
	await t.waitFor(/no echo\): /);
	t.send("FAKE-half");
	t.send("\x03");
	await t.done;
	assert.equal(marker(dir, "s"), "130");
	assert.match(logOf(dir), /interrupted/);
	assert.match(t.screen(), /\necho\r?\n/);
	assert.doesNotMatch(t.screen() + everything(dir), /FAKE-half/);
});

test("an interactive command shows its prompt, keeps its transcript and errors in the log, and not what was typed with echo off", async () => {
	const dir = tmp();
	const t = helper(dir, "i", "read -rs -p 'PIN: ' pin; echo; echo \"checking ${#pin} digits\"; echo 'error: bad PIN' >&2; exit 2");
	await t.waitFor(/PIN: /);
	t.send("FAKE-pin\r");
	await t.done;
	assert.equal(marker(dir, "i"), "2");
	assert.match(logOf(dir), /PIN: \nchecking 8 digits\nerror: bad PIN\n/);
	assert.doesNotMatch(logOf(dir), /\r/);
	for (const seen of [t.screen(), everything(dir)]) assert.doesNotMatch(seen, /FAKE-pin/);
});
