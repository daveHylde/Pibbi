/**
 * `slots.ts line size`: the size a heavy job gets from the records `heavy` keeps of earlier runs.
 *   node --experimental-strip-types --test test/heavy-size.test.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const SLOTS = join(import.meta.dirname, "..", "scripts", "slots.ts");
const REPO = "acme/one";
const dir = mkdtempSync(join(tmpdir(), "heavy-size-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const G = 1024 ** 3;
interface Run {
	cmd: string[] | string;
	repo?: string | null;
	cwd?: string;
	exit?: number;
	run_s?: number;
	cores?: number | null;
	mem?: number | null;
	size?: string | null;
	held?: number | null;
}

const argv = (cmd: string[] | string) => (typeof cmd === "string" ? cmd.split(" ") : cmd);
const record = ({ cmd, repo = REPO, cwd = "/home/u/repos/one", exit = 0, run_s = 60, cores = 1, mem = 1, size = null, held = null }: Run) =>
	JSON.stringify({ run_s, exit, repo, cwd, cmd: argv(cmd), cores, mem_bytes: mem === null ? null : mem * G, size, held_back: held });

let files = 0;
function runsFile(runs: (Run | string)[]): string {
	const file = join(dir, `runs-${++files}.jsonl`);
	writeFileSync(file, runs.map((r) => `${typeof r === "string" ? r : record(r)}\n`).join(""));
	return file;
}

interface Ask {
	min?: string;
	repo?: string;
	cwd?: string;
}

function size(runs: (Run | string)[] | string, cmd: string[] | string, { min, repo = REPO, cwd }: Ask = {}): string {
	const file = typeof runs === "string" ? runs : runsFile(runs);
	const args = ["line", "size", "--repo", repo, ...(min ? ["--min", min] : []), "--runs", file, "--", ...argv(cmd)];
	const r = spawnSync(process.execPath, ["--experimental-strip-types", SLOTS, ...args], { encoding: "utf8", cwd: cwd ?? dir });
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim();
}

const job = "bun run check";

test("the smallest size that holds the highest cores and memory of the last 10 successful runs", () => {
	assert.equal(size([{ cmd: job, cores: 1.9, mem: 1.5 }], job), "S command");
	assert.equal(size([{ cmd: job, cores: 3, mem: 1 }, { cmd: job, cores: 1, mem: 6 }], job), "L command");
	assert.equal(size([{ cmd: job, cores: 9 }], job), "XL command");
	const older = { cmd: job, mem: 15 };
	const ten = Array.from({ length: 10 }, () => ({ cmd: job, mem: 3 }));
	assert.equal(size([older, ...ten], job), "M command");
	assert.equal(size([older, ...ten.slice(1)], job), "XL command");
});

test("the last 2 successful runs in the job's own folder decide before those elsewhere in the repo", () => {
	const here = (over: object) => ({ cmd: job, cwd: dir, mem: 1, ...over });
	const big = { cmd: job, mem: 15 };
	assert.equal(size([here({}), big], job), "S command");
	assert.equal(size([here({ mem: 15 }), here({}), here({ mem: 3 }), big], job), "M command");
	assert.equal(size([here({ mem: 3 }), { cmd: job, mem: 1 }], job), "M command");
	// a failed run there raises it while no 2 later ones succeeded; one that alone failed there leaves it to the others
	assert.equal(size([here({}), here({ exit: 1, mem: 7 }), here({})], job), "L command");
	assert.equal(size([here({ exit: 1, mem: 7 }), here({}), here({})], job), "S command");
	assert.equal(size([big, here({ exit: 1, mem: 1 })], job), "XL command");
	// the same kind of command there does not go before the same command elsewhere
	assert.equal(size([here({ cmd: "bun test a.ts" }), { cmd: "bun test b.ts", mem: 7 }], "bun test b.ts"), "L command");
});

test("heavy and its options are no part of a command", () => {
	for (const nested of ["heavy --size S bun run check", "heavy --max S bun run check", "heavy --max M --size S timeout 60 bun run check"])
		assert.equal(size([{ cmd: job, mem: 3 }], ["bash", "-c", nested]), "M command", nested);
});

test("only memory makes a job XXL", () => {
	assert.equal(size([{ cmd: job, cores: 15 }], job), "XL command");
	assert.equal(size([{ cmd: job, mem: 17 }], job), "XXL command");
	assert.equal(size([{ cmd: job, mem: 40 }], job), "XXL command");
});

test("a failed run can raise the size, never lower it", () => {
	const good = { cmd: job, cores: 3, mem: 3 };
	assert.equal(size([good, { cmd: job, exit: 1, mem: 7 }], job), "L command");
	assert.equal(size([good, { cmd: job, exit: 1, mem: 0.1 }], job), "M command");
	assert.equal(size([{ cmd: job, exit: 1, mem: 0.1 }], job), "L none");
	assert.equal(size([{ cmd: job, exit: 137, mem: 12 }], job), "XL command");
});

test("a job held back for more than a quarter of its run goes one size up, to XL at most", () => {
	const run = (s: string, held: number | null, mem = 1) => [{ cmd: job, cores: 1.9, mem, size: s, held }];
	assert.equal(size(run("S", 0.26), job), "M command");
	assert.equal(size(run("S", 0.25), job), "S command");
	assert.equal(size(run("S", null), job), "S command");
	assert.equal(size(run("L", 0.9), job), "XL command");
	assert.equal(size(run("XL", 0.9), job), "XL command");
	assert.equal(size(run("XXL", 0.9, 20), job), "XXL command");
});

test("a run shorter than a second says nothing about cores, its memory counts", () => {
	assert.equal(size([{ cmd: job, run_s: 0.004, cores: 3.5, mem: 0.01 }], job), "S command");
	assert.equal(size([{ cmd: job, run_s: 0.5, cores: 9, mem: 5 }], job), "L command");
});

test("a run that measured nothing, a broken line and a missing file count for nothing", () => {
	assert.equal(size([{ cmd: job, cores: null, mem: null }], job), "L none");
	assert.equal(size(['{"run_s":', "null", { cmd: job }], job), "S command");
	assert.equal(size(join(dir, "nowhere"), job), "L none");
});

test("the same command in another worktree or temp folder is recognised", () => {
	const other = { cmd: job, mem: 7 }; // the same kind, so that only an exact match answers M
	const at = (was: string, is: string, cwd?: string) =>
		assert.equal(size([{ cmd: was, mem: 3, cwd: "/home/u/repos/one.a" }, { ...other, cmd: was.replace(/\S+$/, "else.ts") }], is, { cwd }), "M command", is);
	at("bun test /home/u/repos/one.a/test/x.ts", "bun test /home/u/repos/One.fix-2/test/x.ts");
	at("bun test /home/u/repos/one.a/test/x.ts", "bun test test/x.ts");
	at("bash /tmp/build.Ab12cd/run.sh", "bash /tmp/build.Zz98yx/run.sh");
	at("bun nx affected -t test --base=4cdc9e6c96c711124bc86cb1f891f3efb9665545", "bun nx affected -t test --base=0123abc");
});

test("timeout, bash -c, env and the verify gate's wrapping are looked through", () => {
	const gate = (check: string) => ["bash", "-c", 'echo >&3; exec bash -c "$@" 3>&-', "bash", check, "check"];
	const runs = [{ cmd: gate("bun run typecheck && bun run check:diff"), mem: 3 }, { cmd: "bun run check:diff", mem: 7 }];
	const both = "bun run typecheck && bun run check:diff";
	for (const cmd of [["bash", "-c", both], ["timeout", "-k", "5", "900", "bash", "-lc", both], ["bash", "-euo", "pipefail", "-c", both], ["bash", "-eoc", "pipefail", both], ["env", "CI=1", "nice", "-n", "5", "bash", "-c", both], gate(both)])
		assert.equal(size(runs, cmd), "M command", cmd.join(" "));
	assert.equal(size(runs, "timeout 400 taskset -c 0-4 bun run check:diff"), "L command");
	assert.equal(size([{ cmd: job, mem: 3 }], ["bash", "-c", `${job}`, "_"]), "M command");
});

test("a new file or filter gets the size of the same kind of command in that repo", () => {
	const kinds: [string | string[], string | string[]][] = [
		["node --experimental-strip-types --test test/a.test.ts", "node --experimental-strip-types --test --test-concurrency=4 --test-name-pattern=x test/b.test.ts"],
		["node --experimental-strip-types scripts/own-tmp.ts node --test test/a.test.ts", "node --test test/b.test.ts"],
		["node scripts/gen.ts 4", "node scripts/gen.ts 5"],
		["go test ./internal/dash/", "go -C tmp-clean test -count=1 ./..."],
		["dotnet build libs/a/a.csproj", "dotnet build --no-restore libs/b/b.csproj"],
		["bun nx test web", "bunx nx run api:test"],
		["bun nx affected -t lint,test --base=abc1234", "bun nx affected --target lint,test -c ci"],
		["bun test scripts/a.test.ts", "bun test scripts/b.test.ts"],
		["npm run check:diff -- a.ts", "npm run check:diff"],
		["tests/heavy/line", "./tests/heavy/line"],
		["scripts/integration-tests-lock.sh dotnet test a", "../../scripts/integration-tests-lock.sh timeout 300 dotnet test b"],
		[["bash", "-c", "cd a && go test ./x 2>&1 | tail -5"], ["bash", "-c", "set -o pipefail; go test ./y > out.log"]],
		["dist/x/Unit -method *A*", "dist/x/Unit -method *B*"],
	];
	for (const [was, is] of kinds) assert.equal(size([{ cmd: was, mem: 3 }], is), "M kind", String(is));
});

test("a new command gets the usual size of its kind, not that of the full suite among them", () => {
	const small = Array.from({ length: 6 }, (_, i) => ({ cmd: `node --test test/${i}.test.ts`, mem: 1 }));
	const suite = { cmd: "node --test test/*.test.ts", mem: 12 };
	assert.equal(size([...small, suite], "node --test test/new.test.ts"), "S kind");
	assert.equal(size([...small, { ...suite, exit: 1 }], "node --test test/new.test.ts"), "S kind");
	assert.equal(size([...small, suite], suite.cmd), "XL command");
	assert.equal(size([...small, { ...suite, exit: 137 }], suite.cmd), "XL kind", "its own failed run still raises it");
	assert.equal(size([small[0]!, suite], "node --test test/new.test.ts"), "XL kind", "of two, the higher");
});

test("another script, subcommand or target is another kind, and without history the job is L", () => {
	const others: [string, string][] = [
		["bun run check:diff", "bun run check:fast"],
		["go build ./...", "go test ./..."],
		["bun nx affected -t lint", "bun nx affected -t build"],
		["node scripts/a.ts", "node scripts/b.ts"],
		["tests/heavy/line", "tests/heavy/run"],
	];
	for (const [was, is] of others) assert.equal(size([{ cmd: was, mem: 3 }], is), "L none", is);
	assert.equal(size([{ cmd: ["bash", "-c", "cd a"], mem: 3 }], ["bash", "-c", "cd b"]), "L none");
	assert.equal(size([{ cmd: job, repo: "acme/two", mem: 3 }], job), "L none");
});

test("a job outside a repo has a history of its own", () => {
	const runs = [{ cmd: job, repo: null, mem: 3 }];
	assert.equal(size(runs, job, { repo: "" }), "M command");
	assert.equal(size(runs, job), "L none");
});

test("a stated smallest size can be raised by the records, never lowered", () => {
	assert.equal(size([], job, { min: "S" }), "S stated");
	assert.equal(size([], job, { min: "XXL" }), "XXL stated");
	assert.equal(size([{ cmd: job, mem: 1 }], job, { min: "XL" }), "XL stated");
	assert.equal(size([{ cmd: job, mem: 3 }], job, { min: "M" }), "M stated");
	assert.equal(size([{ cmd: job, mem: 7 }], job, { min: "M" }), "L command");
	assert.equal(size([{ cmd: "bun test a.ts", mem: 7 }], "bun test b.ts", { min: "M" }), "L kind");
	assert.equal(size([{ cmd: job, exit: 1, mem: 7 }], job, { min: "M" }), "L command");
});

test("only the end of a long records file is read", () => {
	const filler = record({ cmd: `echo ${"x".repeat(1000)}` });
	const runs = [record({ cmd: "bun test old.ts", mem: 3 }), ...Array.from({ length: 5000 }, () => filler), record({ cmd: job, mem: 3 })];
	const file = runsFile(runs);
	assert.equal(size(file, job), "M command");
	assert.equal(size(file, "bun test old.ts"), "L none");
});

test("the records are found beside heavy's log, and wrong arguments are refused", () => {
	const state = join(dir, "state");
	mkdirSync(join(state, "heavy"), { recursive: true });
	writeFileSync(join(state, "heavy", "runs.jsonl"), `${record({ cmd: job, mem: 3 })}\n`);
	const run = (args: string[]) =>
		spawnSync(process.execPath, ["--experimental-strip-types", SLOTS, "line", "size", ...args], { encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: state } });
	assert.equal(run(["--repo", REPO, "--", "bun", "run", "check"]).stdout, "M command\n");
	for (const args of [["--repo", REPO], ["--repo", REPO, "--min", "XS", "--", "true"], ["--", "true"], ["--repo", REPO, "--bad", "1", "--", "true"]])
		assert.equal(run(args).status, 2, args.join(" "));
});

test("a lost run on the other machine, without an exit code, says nothing", () => {
	const lost = '{"run_s":30,"exit":null,"repo":"acme/one","cwd":"/home/u/repos/one","cmd":["bun","run","check"],"cores":12,"mem_bytes":17179869184,"size":"L","held_back":null}';
	assert.equal(size([{ cmd: job, mem: 3 }, lost], job), "M command");
	assert.equal(size([lost], job), "L none");
});
