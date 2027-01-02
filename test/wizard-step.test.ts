import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pty, shellQuote } from "./pty.ts";
import { allDead, forty, scoped, SMALL, smallCaps, STOPPED } from "./caps.ts";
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

/** Runs a secret step, pasting `value` at its prompt. */
async function secret(dir: string, name: string, sink: string, value: string, tell: string[] = []) {
	const t = helper(dir, "s", "--secret", name, "--to", sink, ...tell);
	await t.waitFor(/no echo\): /);
	t.send(`${value}\r`);
	await t.waitFor(/sink exit 0|Press Enter to close this pane: /);
	t.send("\r");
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

test("a session that exports variables named like the helper's own does not get the value into the sink's environment", async () => {
	const dir = tmp();
	const out = tmp();
	const t = pty(`bash ${[STEP, dir, "s", "--secret", "API_TOKEN", "--to", `cat >/dev/null; env >${out}/env`].map(shellQuote).join(" ")}`, { ...process.env, name: "x", value: "x" });
	await t.waitFor(/no echo\): /);
	t.send(`${FAKE}\r`);
	await t.done;
	assert.equal(marker(dir, "s"), "0");
	assert.match(readFileSync(join(out, "env"), "utf8"), /^PATH=/m);
	assert.doesNotMatch(readFileSync(join(out, "env"), "utf8"), /FAKE-not-a-secret/);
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

test("an interactive command has the terminal to itself: what is typed there or shown on stdout is not logged", async () => {
	const dir = tmp();
	const t = helper(dir, "i", "--interactive", "read -r -p 'code: ' c; echo \"got $c\"");
	await t.waitFor(/code: /);
	t.send("FAKE-code\r");
	await t.done;
	assert.match(t.screen(), /got FAKE-code/);
	assert.equal(marker(dir, "i"), "0");
	assert.match(logOf(dir), /interactive: only stderr is logged\n/);
	assert.doesNotMatch(everything(dir), /FAKE-code/);
});

test("an interactive command's stderr is shown at once, a prompt without a newline too, and is in the log before the footer", async () => {
	const dir = tmp();
	const t = helper(dir, "i", "--interactive", "printf 'PIN: ' >&2; read -rs p; echo \"de\"crypted $p; echo wrong PIN >&2; printf 'bye é' >&2; exit 3");
	await t.waitFor(/PIN: /);
	t.send("FAKE-pin\r");
	await t.waitFor(/decrypted FAKE-pin[\s\S]*wrong PIN[\s\S]*bye é[\s\S]*Press Enter/);
	t.send("\r");
	await t.done;
	assert.match(logOf(dir), /only stderr is logged\nPIN: wrong PIN\nbye é\n=== step i end .* exit 3 ===\n$/);
	assert.doesNotMatch(everything(dir), /FAKE-pin|decrypted/);
});

test("a line the program itself echoes on stderr as it is typed is not logged, what it says after that is", async () => {
	const dir = tmp();
	const t = helper(dir, "i", "--interactive", "read -e -r -p 'code: ' c; sleep 0.3; echo refused >&2; exit 1");
	await t.waitFor(/code: /);
	for (const key of "FAKE-typed") {
		t.send(key);
		await new Promise((r) => setTimeout(r, 20));
	}
	t.send("\r");
	await t.waitFor(/FAKE-typed[\s\S]*refused[\s\S]*Press Enter/);
	t.send("\r");
	await t.done;
	assert.doesNotMatch(everything(dir), /FAKE|typed/);
	assert.match(logOf(dir), /refused\n/);
});

test("stderr is in the log of a pane that is closed or interrupted", async () => {
	for (const how of ["close", "ctrl-c"]) {
		const dir = tmp();
		const t = inPane(dir, "i", "--interactive", "trap 'echo cleaned >&2; exit 1' INT HUP; echo no key found >&2; sleep 5", "");
		await t.waitFor(/no key found/);
		if (how === "close") t.kill();
		else t.send("\x03");
		await settled(dir);
		assert.equal(marker(dir, "i"), "130");
		assert.match(logOf(dir), /no key found\n[\s\S]*cleaned\n[\s\S]*interrupted\n\n=== step i end .* exit 130 ===\n$/, how);
	}
});

test("a program the script leaves running with its stderr does not hold the step", async () => {
	const dir = tmp();
	const t = inPane(dir, "i", "--interactive", "echo opened >&2; sleep 20 & exit 0", "");
	const from = Date.now();
	await settled(dir);
	await appears(join(dir, "steps", "i.done"));
	assert.ok(Date.now() - from < 10_000);
	assert.equal(marker(dir, "i"), "0");
	assert.match(logOf(dir), /opened\n/);
	t.kill();
});

test("an interactive command that fails keeps its pane until the user has read why", async () => {
	const dir = tmp();
	const t = helper(dir, "i", "--interactive", "printf 'bad %s\\n' PIN; exit 2", "Unlocks it. Type the PIN.");
	await t.waitFor(/^\x1b\[H\x1b\[2JUnlocks it\. Type the PIN\.\r?\n\r?\n[\s\S]*bad PIN[\s\S]*It failed: exit 2\. Press Enter to close this pane: /);
	assert.equal(existsSync(join(dir, "steps", "i.done")), false);
	t.send("\r");
	await t.done;
	assert.equal(marker(dir, "i"), "2");
	assert.doesNotMatch(everything(dir), /bad PIN/);
});

test("a pane shows what to do, then its result, and a close after the end is no interruption", async () => {
	const dir = tmp();
	const t = pty(`bash ${[STEP, dir, "i", "--interactive", "echo working", "Signs it.\nTouch \x1b[8mthe key."].map(shellQuote).join(" ")}`);
	await t.waitFor(/Signs it\.\r?\nTouch \[8mthe key\.[\s\S]*working[\s\S]*Done\. This pane closes by itself\./);
	for (const end = Date.now() + 5000; existsSync(join(dir, "running")) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
	t.send("\x03");
	await t.done;
	assert.equal(marker(dir, "i"), "0");
	assert.doesNotMatch(logOf(dir), /interrupted|exit 130/);
});

/** The step helper as herdr's pane has it: the terminal's session leader. */
const inPane = (dir: string, ...args: string[]) => pty(`exec bash ${[STEP, dir, ...args].map(shellQuote).join(" ")}`);

const settled = async (dir: string) => {
	for (const end = Date.now() + 5000; existsSync(join(dir, "running")) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
};

test("closing the pane stops the script, and a sink, at once and records an interruption", async () => {
	for (const args of [["--interactive", "echo at work; sleep 1; touch RAN", ""], ["--secret", "T", "--to", "cat >/dev/null; touch WORKS; sleep 1; touch RAN", ""]]) {
		const dir = tmp();
		const t = inPane(dir, "i", ...args.map((a) => a.replace(/(RAN|WORKS)/g, `${dir}/$1`)));
		if (args[0] === "--secret") {
			await t.waitFor(/no echo/);
			t.send(`${TOKEN}\r`);
			for (const end = Date.now() + 5000; !existsSync(join(dir, "WORKS")) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
		} else await t.waitFor(/at work/);
		t.kill();
		await settled(dir);
		assert.equal(marker(dir, "i"), "130");
		await new Promise((r) => setTimeout(r, 1300));
		assert.ok(!existsSync(join(dir, "RAN")), args[0]);
	}
});

test("ctrl-c stops the script, which reads what is typed until then", async () => {
	const dir = tmp();
	const t = inPane(dir, "i", "--interactive", `read -r a; echo "got $a"; sleep 5; touch ${dir}/RAN`, "");
	t.send("word\r");
	await t.waitFor(/got word/);
	t.send("\x03");
	await t.done;
	assert.equal(marker(dir, "i"), "130");
	assert.ok(!existsSync(join(dir, "RAN")));
});

test("a failure is kept on screen past an early Enter, and closing the pane then keeps the step's own exit code", async () => {
	const dir = tmp();
	const t = inPane(dir, "i", "--interactive", "echo at work; sleep 0.5; exit 7", "");
	await t.waitFor(/at work/);
	t.send("\r");
	await t.waitFor(/exit 7\. Press Enter/);
	assert.ok(existsSync(join(dir, "running")), "it waits for an Enter of its own");
	t.kill();
	await settled(dir);
	assert.equal(marker(dir, "i"), "7");
	assert.equal(logOf(dir).match(/ end /g)!.length, 1);
});

test("ctrl-c lets the script, or a sink, clean up before the pane closes", async () => {
	const work = (dir: string) => `trap 'sleep 0.7; touch ${dir}/CLEAN; exit 1' INT; touch ${dir}/WORKS; sleep 5; touch ${dir}/RAN`;
	for (const kind of ["--interactive", "--secret"]) {
		const dir = tmp();
		const t = kind === "--secret" ? inPane(dir, "i", kind, "T", "--to", `cat >/dev/null; ${work(dir)}`, "") : inPane(dir, "i", kind, work(dir), "");
		if (kind === "--secret") {
			await t.waitFor(/no echo/);
			t.send(`${TOKEN}\r`);
		}
		for (const end = Date.now() + 5000; !existsSync(join(dir, "WORKS")) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
		t.send("\x03");
		await t.done;
		assert.ok(existsSync(join(dir, "CLEAN")), kind);
		assert.ok(!existsSync(join(dir, "RAN")), kind);
		assert.equal(marker(dir, "i"), "130");
	}
});

test("a script that leaves the terminal raw still lets Enter close its pane", async () => {
	const dir = tmp();
	const t = inPane(dir, "i", "--interactive", "stty raw -echo; exit 4", "");
	await t.waitFor(/Press Enter/);
	t.send("\r");
	await t.done;
	assert.equal(marker(dir, "i"), "4");
});

/** `step.sh`, a process of its own, gets the small caps from a module loaded ahead of its cap runner. */
function stepCaps<T>(run: () => Promise<T>, env: Record<string, string> = {}) {
	const preset = join(tmp(), "small-caps.mjs");
	writeFileSync(preset, `globalThis[Symbol.for("pibbi.command-cap")] ??= ${JSON.stringify(SMALL)};`);
	return smallCaps(run, { NODE_OPTIONS: `--import=${preset}`, ...env });
}

test("a command step over the cap is stopped with everything it started, and its log says which limit", scoped, async () => {
	const pids = join(tmp(), "pids");
	await stepCaps(async () => {
		const { dir, r, log } = run("c", `echo before; ${forty(pids)}`);
		assert.equal(r.status, 0);
		assert.match(log, /\nbefore\n/);
		assert.match(log, STOPPED);
		assert.match(log, / exit 137 ===\n$/);
		assert.equal(marker(dir, "c"), "137");
		assert.ok(!existsSync(join(dir, "running")));
		await allDead(pids);
	});
});

test("an interactive step and a secret's sink over the cap are stopped, and the log says which limit", scoped, async () => {
	await stepCaps(async () => {
		for (const kind of ["interactive", "sink"]) {
			const dir = tmp();
			const pids = join(tmp(), "pids");
			if (kind === "sink") await secret(dir, "API_TOKEN", forty(pids), TOKEN);
			else {
				const t = helper(dir, "s", "--interactive", forty(pids));
				await t.waitFor(/Press Enter to close this pane: /);
				t.send("\r");
				await t.done;
			}
			assert.equal(marker(dir, "s"), "137", kind);
			assert.match(logOf(dir), STOPPED, kind);
			assert.ok(!everything(dir).includes(TOKEN));
			await allDead(pids);
		}
	});
});

test("a step over the cap is reported also when systemd has not yet seen the scope end", scoped, async () => {
	const bin = tmp();
	const asked = join(bin, "asked");
	const real = spawnSync("bash", ["-c", "command -v systemctl"], { encoding: "utf8" }).stdout.trim();
	// Answers "active" the first time it is asked about a unit, then as systemd does.
	writeFileSync(join(bin, "systemctl"), `#!/bin/sh\ncase "$*" in *" show "*) [ -e ${asked} ] || { : >${asked}; echo ActiveState=active; exit 0; } ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
	await stepCaps(
		async () => {
			const { dir, log } = run("m", "head -c 200m /dev/zero | tail");
			assert.ok(existsSync(asked));
			assert.match(log, /Stopped: the command reached its limit of 64 MB of memory\./);
			assert.equal(marker(dir, "m"), "137");
		},
		{ PATH: `${bin}:${process.env.PATH}` },
	);
});

test("an interrupted capped step ends with all its processes, those that left its process group too", scoped, async () => {
	await stepCaps(async () => {
		const dir = tmp();
		const pids = join(tmp(), "pids");
		const script = `trap 'sleep 2; echo >${dir}/CLEAN; exit 1' INT; for i in 1 2 3; do setsid sleep 30 >/dev/null 2>&1 & echo $! >>${pids}; done; (echo $BASHPID >>${pids}; exec sleep 30) | (echo $BASHPID >>${pids}; echo at work; exec sleep 30)`;
		const t = inPane(dir, "i", "--interactive", script, "");
		await t.waitFor(/at work/);
		t.send("\x03");
		await t.done;
		assert.equal(marker(dir, "i"), "130");
		assert.ok(existsSync(join(dir, "CLEAN")), "the cleanup was cut short");
		await allDead(pids);
	});
});

async function appears(file: string) {
	for (const end = Date.now() + 10_000; !existsSync(file) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
	assert.ok(existsSync(file), `no ${file}`);
}

/** A `command` step, ended once `up` exists as wizard_run tells the agent to: `kill -- -<the pid in running>`. */
async function endStep(dir: string, command: string, up: string) {
	const step = spawn("bash", [STEP, dir, "c", command], { detached: true, stdio: "ignore" });
	const closed = new Promise((resolve) => step.on("close", resolve));
	await appears(up);
	process.kill(-Number(readFileSync(join(dir, "running"), "utf8").split(" ")[1]), "SIGTERM");
	await closed;
}

/** A process that left the command's process group and one that did not, both listed in `pids`. */
const two = (pids: string, up: string) => `setsid sleep 30 >/dev/null 2>&1 & echo $! >>${pids}; sleep 30 & echo $! >>${pids}; echo >${up}; wait`;

test("an ended command step gets the TERM to clean up, and what left its process group ends too", scoped, async () => {
	await stepCaps(async () => {
		const dir = tmp();
		const [pids, up, trapped] = ["pids", "up", "trapped"].map((name) => join(dir, name));
		await endStep(dir, `trap 'sleep 0.3; echo >${trapped}; exit 0' TERM; ${two(pids, up)}`, up);
		assert.ok(existsSync(trapped), "the TERM trap did not run");
		assert.equal(marker(dir, "c"), "130");
		assert.match(logOf(dir), /\ninterrupted\n[\s\S]* exit 130 ===\n$/);
		await allDead(pids);
	});
});

test("an ended command step that ignores the TERM is killed with all its processes", scoped, async () => {
	await stepCaps(async () => {
		const dir = tmp();
		const [pids, up] = ["pids", "up"].map((name) => join(dir, name));
		await endStep(dir, `trap '' TERM HUP; ${two(pids, up)}`, up);
		assert.equal(marker(dir, "c"), "130");
		await allDead(pids);
	});
});

test("an ended command step gets the TERM where no scope can be made, and one ended before its scope is there never runs", scoped, async () => {
	await stepCaps(async () => {
		const bin = tmp();
		const env = { PATH: `${bin}:${process.env.PATH}` };
		const before = process.env.PATH;
		process.env.PATH = env.PATH;
		try {
			writeFileSync(join(bin, "systemd-run"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
			const dir = tmp();
			const [pids, up, trapped] = ["pids", "up", "trapped"].map((name) => join(dir, name));
			await endStep(dir, `trap 'echo >${trapped}; kill $(cat ${pids}); exit 0' TERM; ${two(pids, up)}`, up);
			assert.ok(existsSync(trapped), "the TERM trap did not run");
			assert.equal(marker(dir, "c"), "130");
			await allDead(pids);

			// A systemd that has not made the scope yet: the TERM comes before the scope's mark.
			const early = tmp();
			const asked = join(early, "asked");
			writeFileSync(join(bin, "systemd-run"), `#!/bin/sh\n: >${asked}\nexec sleep 5\n`, { mode: 0o755 });
			await endStep(early, `echo >${early}/RAN`, asked);
			assert.equal(marker(early, "c"), "130");
			assert.ok(!existsSync(join(early, "RAN")));
		} finally {
			process.env.PATH = before;
		}
	});
});

test("a TERM to a pane's group reaches its command once", scoped, async () => {
	await stepCaps(async () => {
		const dir = tmp();
		const [terms, up, done] = ["terms", "up", "done"].map((name) => join(dir, name));
		const t = inPane(dir, "i", "--interactive", `trap 'echo term >>${terms}' TERM; trap '' HUP; (trap '' TERM; exec sleep 3) & p=$!; echo >${up}; while kill -0 $p 2>/dev/null; do wait $p; done; echo >${done}`, "");
		await appears(up);
		process.kill(-Number(readFileSync(join(dir, "running"), "utf8").split(" ")[1]), "SIGTERM");
		await t.done;
		await appears(done);
		assert.equal(readFileSync(terms, "utf8"), "term\n");
	});
});

test("a step runs capped below the cap too, with the same output and exit code", scoped, async () => {
	await stepCaps(async () => {
		const { dir, log } = run("b", "cat /proc/self/cgroup; exit 3");
		assert.match(log, /pibbi-cmd-[a-z0-9]+\.scope/);
		assert.doesNotMatch(log, /Stopped:/);
		assert.equal(marker(dir, "b"), "3");
	});
});

test("a step where no scope can be made, or no node runs, runs as before, exactly once", () => {
	for (const broken of ["systemd-run", "node"]) {
		const bin = tmp();
		const ran = join(bin, "ran");
		writeFileSync(join(bin, broken), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		const dir = tmp();
		spawnSync("bash", [STEP, dir, "n", `echo ran >>${ran}; echo out; exit 4`], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
		assert.equal(readFileSync(ran, "utf8"), "ran\n", broken);
		assert.match(logOf(dir), /\nout\n/);
		assert.equal(marker(dir, "n"), "4");
	}
});
