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
	write("tmp-clean/go.mod", "module example.com/m\n");
	if (report !== null) write("cov/go.cover", report);
	return diffCoverage([join(root, "cov/lcov.info"), flag, join(root, "cov/go.cover")], root);
}

test("diffCoverage judges an added tmp-clean Go line from the go cover profile", () => {
	write("tmp-clean/a.go", "package a\nfunc f() {\n\treturn\n}\n");
	const { messages } = checkGo(goCover(["a.go", 2, 2, 1], ["a.go", 3, 3, 0]));
	expect(messages[0]).toBe("tmp-clean/a.go:3: no test reaches this line: return");
});

test("diffCoverage passes a tmp-clean Go line a covered block reaches", () => {
	write("tmp-clean/a.go", "package a\nfunc f() {\n\treturn\n}\n");
	expect(checkGo(goCover(["a.go", 2, 4, 3])).code).toBe(0);
});

test("diffCoverage skips tmp-clean Go when no go cover profile exists", () => {
	write("tmp-clean/a.go", "package a\nfunc f() {\n\treturn\n}\n");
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

/** A profile of tmp-clean/a.go written as `go test` does: each block is `<l>.<c>,<l>.<c> <stmts> <count>`. */
const goBlocks = (...blocks: string[]) => ["mode: set", ...blocks.map((block) => `example.com/m/a.go:${block}`), ""].join("\n");

test("diffCoverage gives a Go block the same verdict whether its profile starts at the brace (go1.24) or at the first statement (go1.27)", () => {
	write("tmp-clean/a.go", "package a\n\nvar f = func(string) int {\n\treturn 1 // coverage-ignore: x\n} // coverage-ignore: x\n");
	expect(checkGo(goBlocks("3.26,5.2 1 0"))).toEqual({ code: 0, messages: [] });
	expect(checkGo(goBlocks("4.2,5.1 1 0"))).toEqual({ code: 0, messages: [] });

	write("tmp-clean/a.go", "package a\n\nvar f = func(string) int { // why\n\treturn 1\n} // coverage-ignore: x\n");
	for (const block of ["3.26,5.2 1 0", "4.2,5.1 1 0"]) {
		const { messages } = checkGo(goBlocks(block));
		expect(messages).toHaveLength(2);
		expect(messages[0]).toBe("tmp-clean/a.go:4: no test reaches this line: return 1");
	}

	write("tmp-clean/a.go", "package a\n\nvar f = func() int { return 1 }\n");
	expect(checkGo(goBlocks("3.20,3.32 1 0")).messages[0]).toBe("tmp-clean/a.go:3: no test reaches this line: var f = func() int { return 1 }");
});

test("diffCoverage does not judge an added Go comment line, so an unrun body fails alike in both profile shapes", () => {
	write("tmp-clean/a.go", "package a\n\nfunc f(x bool) int {\n\tif x { // why\n\t\t// note\n\t\treturn 1\n\t}\n\treturn 2\n}\n");
	const go124 = checkGo(goBlocks("3.20,4.7 1 1", "4.7,7.3 1 0", "8.2,8.10 1 1"));
	const go127 = checkGo(goBlocks("4.2,4.7 1 1", "6.3,7.1 1 0", "8.2,8.10 1 1"));
	expect(go124).toEqual(go127);
	expect(go124.messages[0]).toBe("tmp-clean/a.go:6: no test reaches this line: return 1");
});

test("diffCoverage gives an unrun Go case the same verdict whether its profile starts after the colon (go1.24) or at the first statement (go1.27)", () => {
	write("tmp-clean/a.go", "package a\n\nfunc f(x int) int {\n\tswitch x {\n\tcase 1: // why\n\t\treturn 1\n\t}\n\treturn 2\n}\n");
	for (const block of ["5.9,6.11 1 0", "6.3,6.11 1 0"]) {
		const { messages } = checkGo(goBlocks(block));
		expect(messages).toHaveLength(2);
		expect(messages[0]).toBe("tmp-clean/a.go:6: no test reaches this line: return 1");
	}
});

test("diffCoverage does not judge an added Go line that holds no statement, so go1.24 and go1.27 profiles give the same verdict", () => {
	const source = [
		"package a",
		"",
		"func elseRun(x int) int {",
		"\tif x > 0 {",
		"\t\tx++",
		"\t} else { // why",
		"\t\tx--",
		"\t}",
		"\treturn x",
		"}",
		"",
		"func empty() {",
		"}",
		"",
		"func emptyComment() {",
		"\t// nothing",
		"}",
		"",
		"func trailing(x *int) {",
		"\t*x++",
		"\t// done",
		"}",
		"",
		"func bare(x *int) {",
		"\t{",
		"\t\t*x++",
		"\t}",
		"}",
		"",
	];
	write("tmp-clean/a.go", source.join("\n"));
	// Both toolchains' own profiles of this file under a test that only calls elseRun(0).
	const go124 = checkGo(
		goBlocks("3.25,4.11 1 1", "4.11,6.3 1 0", "6.8,8.3 1 1", "9.2,9.10 1 1", "12.15,13.2 0 0", "15.22,17.2 0 0", "19.23,22.2 1 0", "24.19,25.2 1 0", "25.2,27.3 1 0"),
	);
	const go127 = checkGo(
		goBlocks("4.2,4.11 1 1", "5.3,6.1 1 0", "7.3,8.1 1 1", "9.2,9.10 1 1", "12.15,12.15 0 0", "15.22,15.22 0 0", "20.2,21.1 1 0", "24.19,24.19 0 0", "26.3,27.1 1 0"),
	);
	expect(go124).toEqual(go127);
	expect(go124.messages.slice(0, -1)).toEqual([
		"tmp-clean/a.go:5: no test reaches this line: x++",
		"tmp-clean/a.go:20: no test reaches this line: *x++",
		"tmp-clean/a.go:26: no test reaches this line: *x++",
	]);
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
	write("tmp-clean/go.mod", "module example.com/m\n");
	write("tmp-clean/a.go", "package a\nfunc f() {\n\treturn\n}\n");
	write("cov/1.lcov", lcov("extensions/old.ts", [1]));
	write("cov/2.lcov", lcov("extensions/old.ts", [1]));
	const run = () => diffCoverage([join(root, "cov/1.lcov"), join(root, "cov/2.lcov"), "--require-go", join(root, "cov/go.cover")], root);
	write("cov/go.cover", goCover(["a.go", 2, 2, 1], ["a.go", 3, 3, 0]));
	expect(run().messages[0]).toBe("tmp-clean/a.go:3: no test reaches this line: return");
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
