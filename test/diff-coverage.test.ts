import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";

import { diffCoverage } from "../scripts/diff-coverage.ts";
import { expect } from "./expect.ts";

let root: string;

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, stdio: "pipe" });

function write(path: string, text: string) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

/** lcov for one file: `hits[i]` is the count of line i + 1; null leaves the line out. */
function lcov(file: string, hits: (number | null)[]) {
	const lines = hits.flatMap((hit, i) => (hit === null ? [] : [`DA:${i + 1},${hit}`]));
	return ["TN:", `SF:${join(root, file)}`, ...lines, "end_of_record", ""].join("\n");
}

function check(report: string) {
	write("cov/lcov.info", report);
	return diffCoverage([join(root, "cov/lcov.info")], root);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pibbi-diff-coverage-"));
	git("init", "-q", "-b", "main");
	write("extensions/old.ts", "export const a = 1;\n");
	write(".gitignore", "cov/\n");
	git("add", ".");
	git("commit", "-q", "-m", "base");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("diffCoverage fails an added extension line no test reaches, naming file and line", () => {
	write("extensions/old.ts", "export const a = 1;\nexport function f() {\n\treturn 2;\n}\n");
	const result = check(lcov("extensions/old.ts", [1, 1, 0, 1]));
	expect(result.code).toBe(1);
	expect(result.messages[0]).toBe("extensions/old.ts:3: no test reaches this line: return 2;");
	expect(result.messages[1]).toContain("// coverage-ignore: <reason>");
});

test("diffCoverage passes when every added line ran", () => {
	write("extensions/old.ts", "export const a = 1;\nexport function f() {\n\treturn 2;\n}\n");
	expect(check(lcov("extensions/old.ts", [1, 1, 3, 1]))).toEqual({ code: 0, messages: [] });
});

test("diffCoverage ignores an unreached line the branch did not add", () => {
	write("extensions/old.ts", "export const a = 1;\nexport const b = 2;\n");
	expect(check(lcov("extensions/old.ts", [0, 1])).code).toBe(0);
});

test("diffCoverage judges an added scripts/ line", () => {
	write("scripts/tool.ts", "export const a = 1;\nprocess.exit(3);\n");
	expect(check(lcov("scripts/tool.ts", [1, 0])).messages[0]).toBe("scripts/tool.ts:2: no test reaches this line: process.exit(3);");
});

test("diffCoverage fails a changed file no test loads, naming its first added line", () => {
	write("extensions/new.ts", "export const a = 1;\nexport const b = 2;\n");
	expect(check(lcov("extensions/old.ts", [1])).messages[0]).toBe("extensions/new.ts:1: no test imports or runs this file (2 added lines)");
});

test("diffCoverage skips a line ending in a coverage-ignore comment with a reason", () => {
	write("extensions/old.ts", "export const a = 1;\nmain(); // coverage-ignore: CLI entry\n");
	expect(check(lcov("extensions/old.ts", [1, 0])).code).toBe(0);
});

test("diffCoverage still fails a coverage-ignore comment without a reason", () => {
	write("extensions/old.ts", "export const a = 1;\nmain(); // coverage-ignore:\n");
	expect(check(lcov("extensions/old.ts", [1, 0])).code).toBe(1);
});

test("diffCoverage leaves out tests, nested vendored files and paths outside the judged folders", () => {
	write("extensions/old.test.ts", "x();\n");
	write("extensions/slim-lib/vendor/x.js", "x();\n");
	write("vendor/remote-pi/dist/index.js", "x();\n");
	write("test/x.test.ts", "x();\n");
	write("smoke.ts", "x();\n");
	expect(check(lcov("extensions/old.ts", [1]))).toEqual({ code: 0, messages: [] });
});

test("diffCoverage fails closed on a missing lcov file", () => {
	const result = diffCoverage([join(root, "nope.info")], root);
	expect(result.code).toBe(1);
	expect(result.messages[0]).toContain("cannot read");
});

test("diffCoverage prints usage without exactly one lcov argument", () => {
	const usage = { code: 2, messages: ["Usage: diff-coverage.ts [--go|--require-go <go.cover>] <lcov.info>..."] };
	expect(diffCoverage([], root)).toEqual(usage);
	expect(diffCoverage(["--go", "go.cover"], root)).toEqual(usage);
	expect(diffCoverage(["lcov.info", "--require-go"], root)).toEqual(usage);
});

test("diffCoverage reads paths right under diff.noprefix and skips a deleted file and an untracked symlink", () => {
	git("config", "diff.noprefix", "true");
	write("extensions/gone.ts", "export const g = 1;\n");
	git("add", ".");
	git("commit", "-q", "-m", "gone");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	rmSync(join(root, "extensions/gone.ts"));
	symlinkSync(join(root, "extensions/old.ts"), join(root, "extensions/link.ts"));
	write("extensions/old.ts", "export const a = 1;\nexport const b = 2;\n");
	const { messages } = check(lcov("extensions/old.ts", [1, 0]));
	expect(messages).toHaveLength(2);
	expect(messages[0]).toBe("extensions/old.ts:2: no test reaches this line: export const b = 2;");
});

test("diffCoverage passes outside a git repo", () => {
	const outside = mkdtempSync(join(tmpdir(), "pibbi-no-git-"));
	try {
		expect(diffCoverage([join(outside, "nope.info")], outside)).toEqual({ code: 0, messages: [] });
	} finally {
		rmSync(outside, { recursive: true, force: true });
	}
});

test("diffCoverage passes without origin/main", () => {
	git("update-ref", "-d", "refs/remotes/origin/main");
	write("extensions/old.ts", "export const a = 1;\nexport const b = 2;\n");
	expect(diffCoverage([join(root, "nope.info")], root)).toEqual({ code: 0, messages: [] });
});

test("the script prints each problem to stderr and exits 1", () => {
	write("extensions/old.ts", "export const a = 1;\nexport const b = 2;\n");
	write("cov/lcov.info", lcov("extensions/old.ts", [1, 0]));
	const script = fileURLToPath(new URL("../scripts/diff-coverage.ts", import.meta.url));
	const result = spawnSync(process.execPath, ["--experimental-strip-types", script, "cov/lcov.info"], { cwd: root, encoding: "utf8" });
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("extensions/old.ts:2: no test reaches this line");
});

/** A `go test -coverprofile` file for module `example.com/m`: each block is `[file, start, end, count]`. */
function goCover(...blocks: [string, number, number, number][]) {
	return ["mode: set", ...blocks.map(([file, start, end, count]) => `example.com/m/${file}:${start}.2,${end}.10 1 ${count}`), ""].join("\n");
}

function checkGo(report: string | null, flag = "--go") {
	write("cov/lcov.info", lcov("extensions/old.ts", [1]));
	write("tingfinn/go.mod", "module example.com/m\n");
	if (report !== null) write("cov/go.cover", report);
	return diffCoverage([join(root, "cov/lcov.info"), flag, join(root, "cov/go.cover")], root);
}

test("diffCoverage judges an added tingfinn Go line from the go cover profile", () => {
	write("tingfinn/a.go", "package a\nfunc f() {\n\treturn\n}\n");
	const { messages } = checkGo(goCover(["a.go", 2, 2, 1], ["a.go", 3, 3, 0]));
	expect(messages[0]).toBe("tingfinn/a.go:3: no test reaches this line: return");
});

test("diffCoverage passes a tingfinn Go line a covered block reaches", () => {
	write("tingfinn/a.go", "package a\nfunc f() {\n\treturn\n}\n");
	expect(checkGo(goCover(["a.go", 2, 4, 3])).code).toBe(0);
});

test("diffCoverage skips tingfinn Go when no go cover profile exists", () => {
	write("tingfinn/a.go", "package a\nfunc f() {\n\treturn\n}\n");
	expect(checkGo(null).code).toBe(0);
});

test("diffCoverage judges an added vendor line the tests load, not a vendor file they never load", () => {
	write("vendor/pkg/index.js", "const a = 1;\nthrow new Error('patched');\n");
	write("vendor/pkg/other.js", "const b = 1;\n");
	const { code, messages } = check(lcov("vendor/pkg/index.js", [1, 0]));
	expect(code).toBe(1);
	expect(messages[0]).toBe("vendor/pkg/index.js:2: no test reaches this line: throw new Error('patched');");
	expect(messages.length).toBe(2);
});

/** Four shard reports; `perShard[i]` are shard i + 1's counts for extensions/old.ts, null where it never loaded the file. */
function checkShards(perShard: (number[] | null)[]) {
	const files = perShard.map((hits, i) => {
		write(`cov/shard-${i + 1}.lcov`, lcov(hits ? "extensions/old.ts" : "extensions/elsewhere.ts", hits ?? [1]));
		return join(root, `cov/shard-${i + 1}.lcov`);
	});
	return diffCoverage(files, root);
}

for (const shard of [1, 2, 3, 4]) {
	test(`diffCoverage passes a line only shard ${shard} of 4 reaches`, () => {
		write("extensions/old.ts", "export const a = 1;\nexport const b = 2;\n");
		expect(checkShards([1, 2, 3, 4].map((i) => [1, i === shard ? 1 : 0]))).toEqual({ code: 0, messages: [] });
	});

	test(`diffCoverage passes a file only shard ${shard} of 4 loads`, () => {
		write("extensions/old.ts", "export const a = 1;\nexport const b = 2;\n");
		expect(checkShards([1, 2, 3, 4].map((i) => (i === shard ? [1, 1] : null)))).toEqual({ code: 0, messages: [] });
	});
}

test("diffCoverage fails a line no shard reaches", () => {
	write("extensions/old.ts", "export const a = 1;\nexport const b = 2;\n");
	const { code, messages } = checkShards([[1, 0], null, [1, 0], [1, 0]]);
	expect(code).toBe(1);
	expect(messages[0]).toBe("extensions/old.ts:2: no test reaches this line: export const b = 2;");
});

test("diffCoverage judges Go beside several lcov files", () => {
	write("tingfinn/go.mod", "module example.com/m\n");
	write("tingfinn/a.go", "package a\nfunc f() {\n\treturn\n}\n");
	write("cov/1.lcov", lcov("extensions/old.ts", [1]));
	write("cov/2.lcov", lcov("extensions/old.ts", [1]));
	const run = () => diffCoverage([join(root, "cov/1.lcov"), join(root, "cov/2.lcov"), "--require-go", join(root, "cov/go.cover")], root);
	write("cov/go.cover", goCover(["a.go", 2, 2, 1], ["a.go", 3, 3, 0]));
	expect(run().messages[0]).toBe("tingfinn/a.go:3: no test reaches this line: return");
	write("cov/go.cover", goCover(["a.go", 2, 4, 1]));
	expect(run().code).toBe(0);
});

for (const [name, text] of [["missing", null], ["empty", ""], ["without any record", "TN:\n"]] as const) {
	test(`diffCoverage fails one shard's lcov file ${name}, naming it`, () => {
		write("cov/1.lcov", lcov("extensions/old.ts", [1]));
		if (text !== null) write("cov/2.lcov", text);
		const { code, messages } = diffCoverage([join(root, "cov/1.lcov"), join(root, "cov/2.lcov")], root);
		expect(code).toBe(1);
		expect(messages[0]).toContain("cov/2.lcov");
	});
}

test("diffCoverage fails an unreadable lcov file", () => {
	mkdirSync(join(root, "cov/1.lcov"), { recursive: true });
	expect(diffCoverage([join(root, "cov/1.lcov")], root).code).toBe(1);
});

for (const [name, text] of [["missing", null], ["empty", ""], ["without any block of the module", "mode: set\n"]] as const) {
	test(`diffCoverage with --require-go fails a go cover profile ${name}, even with no Go line added`, () => {
		const { code, messages } = checkGo(text, "--require-go");
		expect(code).toBe(1);
		expect(messages[0]).toContain("go.cover");
	});
}
