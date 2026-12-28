// Pibbi's targeted check command (scripts/targeted-check.ts) on a small repo made for the test. `node` and `go` on its
// PATH are stubs that record what would run. The made-up names must match no file of this repo: a test that names a
// file is tied to it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const SCRIPT = fileURLToPath(new URL("../scripts/targeted-check.ts", import.meta.url));

// `node scripts/own-tmp.ts CMD...` goes on to CMD, as the real one does, or with REAL_NODE to the real one.
const STUB = `#!/bin/sh
case "$2" in *own-tmp.ts) [ -n "$REAL_NODE" ] && exec "$REAL_NODE" "$@"; shift 2; exec "$@" ;; esac
echo "\${0##*/} \${PWD##*/} $*" >>"$CALLS"
exit \${STUB_EXIT:-0}
`;

const FILES: Record<string, string> = {
	"extensions/alpha.ts": "export {};",
	"extensions/beta.ts": "export {};",
	"extensions/gadget/index.ts": "export {};",
	"extensions/widget/index.ts": "export {};",
	"extensions/untested.ts": "export {};",
	"extensions/parted.ts": "export {};",
	"test/parted.test.ts": 'import "../extensions/parted.ts";',
	"test/parted.part2.test.ts": 'await import("./parted.test.ts");',
	"skills/suite/sprocket/SKILL.md": "",
	"skills/suite/cog/SKILL.md": "",
	"agents/flange.md": "",
	"lonely/orphan.sh": "",
	"manifest.json": "{}",
	"lonely/manifest.json": "{}",
	"test/helper-gizmo.ts": "export {};",
	"test/alpha.test.ts": 'import "../extensions/alpha.ts";',
	"test/beta.test.ts": 'import "../extensions/beta.ts";\nimport "./helper-gizmo.ts";',
	"test/gadget.test.ts": 'await import("../extensions/gadget/index.ts");',
	"test/widget.test.ts": 'join(ROOT, "extensions", "widget", "index.ts");',
	"test/sprocket.test.ts": 'skill("sprocket", "SKILL.md");',
	"test/sprocket-folder.test.ts": 'const DIR = "../skills/suite/sprocket";\nread(`${DIR}/SKILL.md`);',
	"test/agents.test.ts": 'readdirSync(new URL("../agents", import.meta.url));',
	"test/manifest.test.ts": 'read(new URL("../manifest.json", import.meta.url));',
	"test/flange.test.ts": 'read("flange.md");',
	"test/repo-wide.test.ts": 'execFileSync("git", ["ls-files"]);',
	"tmp-clean/go.mod": "module x",
	"tmp-clean/internal/tested/a.go": "package tested",
	"tmp-clean/internal/tested/a_test.go": "package tested",
	"tmp-clean/internal/bare/b.go": "package bare",
};
const EVERY_TEST = "test/*.test.ts";

let root: string;
let repo: string;
before(() => {
	root = mkdtempSync(join(tmpdir(), "pibbi-targeted-check-"));
	repo = join(root, "repo");
	for (const [file, text] of Object.entries(FILES)) {
		mkdirSync(dirname(join(repo, file)), { recursive: true });
		writeFileSync(join(repo, file), text);
	}
	execFileSync("git", ["init", "-q"], { cwd: repo });
	for (const name of ["node", "go"]) {
		writeFileSync(join(root, name), STUB);
		chmodSync(join(root, name), 0o755);
	}
});
after(() => rmSync(root, { recursive: true, force: true }));

/** What the command starts for `args`: the node test files and the Go packages, and each test command's limit flags. */
function run(args: string[], env: Record<string, string> = {}, cwd = repo) {
	const calls = join(root, "calls");
	writeFileSync(calls, "");
	const inherited = { ...process.env };
	for (const name of ["HEAVY_SLOT", "HEAVY_CORES", "TEST_CONCURRENCY"]) delete inherited[name];
	const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
		cwd,
		env: { ...inherited, PATH: `${root}${delimiter}${process.env.PATH}`, CALLS: calls, ...env },
		encoding: "utf8",
	});
	const lines = readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => l.split(" "));
	const nodeTests = lines.filter(([name]) => name === "node").flatMap((l) => l.filter((a) => /\.test\.ts$/.test(a)));
	const go = lines.filter(([name]) => name === "go").flatMap((l) => l.filter((a) => a.startsWith("./")));
	const limits = lines.map((l) => l.filter((a) => /^(--test-concurrency|-p|-parallel)=/.test(a)).join(" "));
	return { status: r.status, tests: nodeTests.sort(), go: go.sort(), limits, stdout: r.stdout, stderr: r.stderr };
}
const ran = (args: string[]) => {
	const { status, tests, go } = run(args);
	return { status, tests, go };
};
// the repo-wide test reads every file, so it runs with any change
const tied = (...tests: string[]) => ({ status: 0, tests: ["test/repo-wide.test.ts", ...tests.map((t) => `test/${t}.test.ts`)].sort(), go: [] });
const WHOLE = { status: 0, tests: [EVERY_TEST], go: ["./..."] };

for (const [name, args, expected] of [
	["a changed source file runs the test that imports it", ["extensions/alpha.ts"], tied("alpha")],
	["a changed test runs", ["test/beta.test.ts"], tied("beta")],
	["a changed test helper runs the tests that import it", ["test/helper-gizmo.ts"], tied("beta")],
	["a shared file name counts only with its directory", ["extensions/gadget/index.ts"], tied("gadget")],
	["a file at the root that shares its name runs the test that names its path", ["manifest.json"], tied("manifest")],
	["a path given in pieces names its file", ["extensions/widget/index.ts"], tied("widget")],
	["a changed skill text runs the tests that name it, also with its folder in a constant", ["skills/suite/sprocket/SKILL.md"], tied("sprocket", "sprocket-folder")],
	["a changed agent file also runs the test that reads its whole directory", ["agents/flange.md"], tied("agents", "flange")],
	["several files run the tests of each", ["extensions/alpha.ts", "extensions/beta.ts"], tied("alpha", "beta")],
	["a file only a parted test names runs each of its parts", ["extensions/parted.ts"], tied("parted", "parted.part2")],
] as const) {
	test(`given ${name}`, () => assert.deepEqual(ran([...args]), expected));
}

test("given a changed Go file, the Go tests of its package run", () => {
	assert.deepEqual(ran(["tmp-clean/internal/tested/a.go"]), { ...tied(), go: ["./internal/tested"] });
});

test("the Go tests run with all of go vet", () => {
	run([]);
	assert.match(readFileSync(join(root, "calls"), "utf8"), /^go tmp-clean test -vet=all \.\/\.\.\.$/m);
});

test("given a changed go.mod, every Go test runs", () => {
	assert.deepEqual(ran(["tmp-clean/go.mod"]), { ...tied(), go: ["./..."] });
});

for (const [name, args] of [
	["no arguments (nothing changed, or only deletions)", []],
	["a source file no test names", ["extensions/untested.ts"]],
	["a code file outside every test's reach", ["lonely/orphan.sh"]],
	["a skill text no test names", ["skills/suite/cog/SKILL.md"]],
	["a Go file whose package has no tests", ["tmp-clean/internal/bare/b.go"]],
	["one untied file among tied ones", ["extensions/alpha.ts", "extensions/untested.ts"]],
] as const) {
	test(`given ${name}, the whole suite runs`, () => assert.deepEqual(ran([...args]), WHOLE));
}

for (const [name, env, expected] of [
	["no limit outside heavy", {}, ["", ""]],
	["4 inside a heavy slot", { HEAVY_SLOT: "1" }, ["--test-concurrency=4", "-p=4 -parallel=4"]],
	["the job's cores under heavy", { HEAVY_SLOT: "1", HEAVY_CORES: "12" }, ["--test-concurrency=12", "-p=12 -parallel=12"]],
	["TEST_CONCURRENCY wins over heavy", { TEST_CONCURRENCY: "6", HEAVY_SLOT: "1" }, ["--test-concurrency=6", "-p=6 -parallel=6"]],
] as const) {
	test(`the test processes: ${name}`, () => assert.deepEqual(run([], env).limits, expected));
}

test("without Go installed, the Go tests are skipped as in the full check", () => {
	const bin = join(root, "no-go");
	mkdirSync(bin);
	for (const name of ["sh", "git"]) symlinkSync(execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim(), join(bin, name));
	writeFileSync(join(bin, "node"), STUB);
	chmodSync(join(bin, "node"), 0o755);
	const { status, tests, go } = run([], { PATH: bin });
	assert.deepEqual({ status, tests, go }, { ...WHOLE, go: [] });
});

test("conflict markers in tracked files name file and line before any test starts", () => {
	const file = join(repo, "extensions/alpha.ts");
	writeFileSync(file, "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n");
	execFileSync("git", ["add", "--", "extensions/alpha.ts"], { cwd: repo });
	try {
		const r = run(["extensions/alpha.ts"]);
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /extensions\/alpha\.ts:1:<<<<<<< HEAD/);
		assert.match(r.stderr, /extensions\/alpha\.ts:5:>>>>>>> branch/);
		assert.deepEqual(r.tests, []);
	} finally {
		writeFileSync(file, FILES["extensions/alpha.ts"]);
		execFileSync("git", ["rm", "--cached", "-q", "-f", "--", "extensions/alpha.ts"], { cwd: repo });
	}
});

test("a conflict-marker read failure exits 2 before any test starts", () => {
	const outside = join(root, "outside");
	mkdirSync(outside);
	const r = run([], {}, outside);
	assert.equal(r.status, 2, r.stderr);
	assert.match(r.stderr, /^targeted-check: .+/);
	assert.deepEqual(r.tests, []);
	assert.deepEqual(r.go, []);
});

test("outside a heavy slot, the whole suite is refused before any test starts", () => {
	const bin = join(root, "with-heavy");
	mkdirSync(bin);
	writeFileSync(join(bin, "heavy"), "#!/bin/sh\n"); // never the machine's
	chmodSync(join(bin, "heavy"), 0o755);
	const { status, tests, go } = run([], { PATH: [bin, root, process.env.PATH].join(delimiter), CI: "", REAL_NODE: process.execPath });
	assert.notEqual(status, 0);
	assert.deepEqual({ tests, go }, { tests: [], go: [] });
});

test("given a failing test run, the command fails", () => {
	assert.notEqual(run(["extensions/alpha.ts"], { STUB_EXIT: "3" }).status, 0);
});

test("Pibbi's gate settings name the targeted check: the type check, then the tests of the changed files", () => {
	const { pibbi } = JSON.parse(readFileSync(new URL("../.pi/settings.json", import.meta.url), "utf8"));
	assert.equal(pibbi.verifyGate.targetedCheck, 'node --experimental-strip-types scripts/conflict-markers.ts && bun run typecheck && node --experimental-strip-types scripts/targeted-check.ts "$@"');
});

// CI splits the full check over several jobs, so compare what both run in the end, through package.json's scripts.
test("the full check and CI run the same: the type check, every node test, the Go tests, diff coverage, Verified by and the load smoke", () => {
	const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
	const { scripts } = JSON.parse(read("../package.json"));
	const expand = (command: string): string => command + [...command.matchAll(/(?:bun|npm) run ([\w:]+)/g)].map((m) => `\n${expand(scripts[m[1]])}`).join("");
	const parts = {
		"type check": /\btsc --noEmit/,
		"node test runner": /\bnode --experimental-strip-types --test /,
		"every node test": /"test\/\*\.test\.ts"/,
		"Go tests": /\bgo test\b.* \.\/\.\.\./,
		"diff coverage": /scripts\/diff-coverage\.ts/,
		"Verified by": /scripts\/changelog-verified\.ts/,
		"load smoke": /\bsmoke\.ts/,
	};
	const runsIn = (commands: string) => Object.entries(parts).flatMap(([name, part]) => (part.test(expand(commands)) ? [name] : []));
	const ci = Object.values(parse(read("../.github/workflows/smoke.yml")).jobs as Record<string, { steps: { run?: string }[] }>)
		.flatMap((job) => job.steps.map((step) => step.run ?? ""))
		.join("\n");
	const full = JSON.parse(read("../.pi/settings.json")).pibbi.verifyGate.check;
	assert.deepEqual({ full: runsIn(full), ci: runsIn(ci) }, { full: Object.keys(parts), ci: Object.keys(parts) });
});
