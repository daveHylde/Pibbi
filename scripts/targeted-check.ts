// Pibbi's targeted check, after the type check (`pibbi.verifyGate.targetedCheck` in .pi/settings.json): the tests tied
// to the changed code files given as arguments. Run at the repo root.
//   - a changed test, and every test that names a changed file (an import is a name), itself or through a helper under
//     test/ that it names, and every part of a test file run in parts
//   - the Go tests of a changed file's package under tmp-clean/ (every package for go.mod or go.sum), vetted
//   - a test that lists the repo (`ls-files`), and one that reads a directory the file is in (`readdir`); neither ties
//     the file, as they name no file
// The whole suite runs when a file is tied to no test, and without arguments: the gate passes none after only deletions
// or a merge of the default branch. A file is tied by text, so a test that builds its path at run time is found only through the
// directory it reads.
// The tests run through own-tmp.ts, which refuses them outside a heavy slot: run this as `heavy node … targeted-check.ts`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { conflictMarkers } from "./conflict-markers.ts";

try {
	const markers = conflictMarkers();
	if (markers) {
		console.error(markers.trimEnd());
		process.exit(1);
	}
} catch (e) {
	console.error("targeted-check: " + (e as Error).message);
	process.exit(2);
}

const changed = process.argv.slice(2);
const files = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 1 << 26 })
	.stdout.split("\0")
	.filter((f) => f && existsSync(f));
const tests = files.filter((f) => /^test\/[^/]+\.test\.ts$/.test(f));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (text: string, pattern: string) => new RegExp(pattern).test(text);
const shared = (name: string) => files.filter((f) => basename(f) === name).length > 1;

// Each test's text, with that of the helpers it names; a part of a test file (test/parts.ts) has that file's too.
const helpers = files.filter((f) => f.startsWith("test/") && !tests.includes(f));
const texts = new Map(
	tests.map((test) => {
		let text = readFileSync(test, "utf8");
		const whole = /^await import\("\.\/([\w.-]+\.test\.ts)"\);$/m.exec(text)?.[1];
		if (whole) text += `\n${readFileSync(`test/${whole}`, "utf8")}`;
		const left = new Set(helpers);
		for (let grew = true; grew; ) {
			grew = false;
			for (const helper of left) {
				if (!names(text, `(?<![\\w.-])${escape(basename(helper))}`)) continue;
				left.delete(helper);
				text += `\n${readFileSync(helper, "utf8")}`;
				grew = true;
			}
		}
		return [test, text];
	}),
);

/** Whether `text` names `file`: by its file name (with its directory, or beside a constant holding it, when other files share the name), or, for a skill, prompt, agent or role, by the name it goes by. */
function mentions(text: string, file: string): boolean {
	const name = basename(file);
	const parent = file.includes("/") ? basename(dirname(file)) : "";
	const path = !shared(name)
		? `(?<![\\w.-])${escape(name)}(?![\\w-])`
		: parent
			? `(?<![\\w.-])${escape(parent)}["'\`,\\s/]+${escape(name)}(?![\\w-])`
			: `["'\`](\\.\\.?/)*${escape(name)}["'\`]`;
	// a shared name is also named through a constant that holds its directory: `const DIR = "…/sprocket"; `${DIR}/SKILL.md``
	const held = shared(name) && parent !== "" && names(text, `["'\`][^"'\`\n]*/${escape(parent)}/?["'\`]`) && names(text, `/${escape(name)}(?![\\w-])`);
	const called = name === "SKILL.md" ? parent : /^(prompts|agents|roles)\/.+\.md$/.test(file) ? name.slice(0, -3) : undefined;
	return names(text, path) || held || (called !== undefined && names(text, `["'\`]${escape(called)}["'\`]`));
}

/** Whether `text` reads a directory `file` is in. */
const readsDirOf = (text: string, file: string) =>
	text.includes("readdir") && file.includes("/") && names(text, `["'\`](\\.\\.?/)*${escape(file.split("/")[0])}/?["'\`]`);

/** The package of a file under tmp-clean/ as `go test` takes it, when that package has tests. */
function goPackage(file: string): string | undefined {
	if (!file.startsWith("tmp-clean/")) return undefined;
	if (/\/go\.(mod|sum)$/.test(file)) return "./...";
	const has = (dir: string, suffix: string) => files.some((f) => dirname(f) === dir && f.endsWith(suffix));
	let dir = dirname(file);
	while (dir !== "tmp-clean" && !has(dir, ".go")) dir = dirname(dir);
	if (!has(dir, "_test.go")) return undefined;
	return dir === "tmp-clean" ? "." : `./${dir.slice("tmp-clean/".length)}`;
}

const picked = new Set(tests.filter((test) => texts.get(test)!.includes("ls-files")));
const packages = new Set<string>();
let whole = changed.length === 0;
for (const file of changed) {
	const tied = tests.filter((test) => test === file || mentions(texts.get(test)!, file));
	const pkg = goPackage(file);
	for (const test of tied) picked.add(test);
	for (const test of tests) if (readsDirOf(texts.get(test)!, file)) picked.add(test);
	if (pkg) packages.add(pkg);
	if (!tied.length && !pkg) {
		console.log(`targeted-check: no test is tied to ${file}, so the whole suite runs`);
		whole = true;
	}
}
if (!changed.length) console.log("targeted-check: no changed file given, so the whole suite runs");

// The limit on test processes that `npm test` and `check:diff` have.
const limit = process.env.TEST_CONCURRENCY || process.env.HEAVY_CORES || (process.env.HEAVY_SLOT ? "4" : "");
const ownTmp = fileURLToPath(new URL("./own-tmp.ts", import.meta.url));
function run(cwd: string, command: string[]) {
	const { status } = spawnSync("node", ["--experimental-strip-types", ownTmp, ...command], { cwd, stdio: "inherit" });
	if (status !== 0) process.exit(status ?? 1);
}
const nodeTests = whole ? ["test/*.test.ts"] : [...picked].sort();
if (nodeTests.length) run(".", ["node", "--experimental-strip-types", "--test", ...(limit ? [`--test-concurrency=${limit}`] : []), ...nodeTests]);
const goTests = whole || packages.has("./...") ? ["./..."] : [...packages].sort();
const hasGo = () => spawnSync("sh", ["-c", "command -v go"]).status === 0;
if (goTests.length && !hasGo()) console.log("targeted-check: Go is not installed, so its tests are skipped");
else if (goTests.length) run(join(".", "tmp-clean"), ["go", "test", "-vet=all", ...(limit ? [`-p=${limit}`, `-parallel=${limit}`] : []), ...goTests]);
