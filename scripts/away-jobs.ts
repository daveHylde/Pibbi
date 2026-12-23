/**
 * The heavy jobs that may run on the other machine (docs/adr/0004-jobs-move-and-only-listed-ones.md): lint, type checks
 * and unit tests of the repos named here, which change nothing outside their checkout. A job matches on its whole
 * argument list; an unknown flag, or anything a shell would read, means it stays. Both machines read this list.
 */

export interface Listed {
	/** Installed again when this file of the repo's root changes. */
	lockfile: string;
	install: string[];
	/** What the other machine needs on PATH. */
	tools: string[];
	/** Ignored files the job leaves for its caller, copied back. */
	results: string[];
	/** A commit the job compares with: it must be an ancestor of HEAD. */
	base?: string;
}

/** The only variables of the caller a moved job gets, when they are set there. */
export const ENV = ["CI", "FORCE_COLOR", "NO_COLOR", "TERM", "TEST_CONCURRENCY", "NX_BASE", "NX_HEAD"] as const;

const SHELL = /[;&|`$<>\\\n]/;

const PIBBI = { lockfile: "package-lock.json", install: ["npm", "ci"], results: [] };
const JOBBI = {
	lockfile: "bun.lock",
	install: ["bun", "install", "--frozen-lockfile"],
	tools: ["bun", "node", "dotnet", "cargo"],
	results: [
		"libs/dotnet/*/TestResults/*/coverage.cobertura.xml",
		"apps/tools/*/TestResults/*/coverage.cobertura.xml",
		"coverage/*/lcov.info",
		"tools/address-register/target/llvm-cov.json",
	],
};

/** `args` after the flags of `node --test`: the test files, one or more. */
function nodeTest(args: string[]): boolean {
	let words = args[0] === "--experimental-strip-types" ? args.slice(1) : args;
	if (words[0] !== "--test") return false;
	words = words.slice(1);
	while (words[0]?.startsWith("-")) {
		if (/^--test-concurrency=\d+$/.test(words[0]) || /^--test-name-pattern=./.test(words[0])) words = words.slice(1);
		else if (words[0] === "--test-name-pattern" && words[1] !== undefined) words = words.slice(2);
		else return false;
	}
	return words.length > 0 && words.every((file) => /^test\/[\w.*-]+\.test\.ts$/.test(file));
}

function goTest(args: string[]): boolean {
	for (let i = 0; i < args.length; i++) {
		const word = args[i]!;
		if (/^-(race|v|short)$/.test(word)) continue;
		const valued = /^-(count|run|timeout)(=.+)?$/.exec(word);
		if (valued) {
			if (!valued[2] && args[++i] === undefined) return false;
		} else if (!/^\.(\/[\w.-]+)*(\/\.\.\.)?$/.test(word) || word.split("/").includes("..")) return false;
	}
	return true;
}

function pibbi(argv: string[]): Listed | undefined {
	const [program, ...args] = argv;
	if (program === "go" && args[0] === "test" && goTest(args.slice(1))) return { ...PIBBI, tools: ["go", "git"] };
	if ((program === "npm" || program === "bun") && args.length === 2 && args[0] === "run" && /^(typecheck|test|check:diff)$/.test(args[1]!))
		return { ...PIBBI, tools: [program, "node", "npm", "git"] };
	if (program !== "node") return undefined;
	const own = args[0] === "--experimental-strip-types" ? args.slice(1) : args;
	const found = own[0] === "scripts/own-tmp.ts" ? own[1] === "node" && nodeTest(own.slice(2)) : nodeTest(args);
	return found ? { ...PIBBI, tools: ["node", "npm", "git"] } : undefined;
}

function jobbi(argv: string[]): Listed | undefined {
	if (argv.slice(0, 3).join(" ") !== "bun nx affected") return undefined;
	const targets: string[] = [];
	const excluded: string[] = [];
	let base: string | undefined;
	const args = argv.slice(3);
	for (let i = 0; i < args.length; i++) {
		const [flag, ...rest] = args[i]!.split("=");
		const value = () => (rest.length ? rest.join("=") : (args[++i] ?? ""));
		if (args[i] === "-t") while (args[i + 1] !== undefined && !args[i + 1]!.startsWith("-")) targets.push(...args[++i]!.split(","));
		else if (flag === "--base") base = value();
		else if (flag === "--exclude") excluded.push(...value().split(","));
		else if (flag === "--output-style" && /^[\w-]+$/.test(value())) continue;
		else if (args[i] === "-c" && /^(no-sandbox-coverage|coverage)$/.test(args[i + 1] ?? "")) i++;
		else return undefined;
	}
	if (!targets.length || !targets.every((t) => /^(lint|test|typecheck)$/.test(t))) return undefined;
	// Integration tests start containers and need their own limit on runs at once: they stay.
	if (targets.includes("test") && !excluded.includes("dotnet-application-integrationtests")) return undefined;
	if (!/^[0-9a-f]{40}$/.test(base ?? "")) return undefined;
	return { ...JOBBI, tools: targets.includes("test") ? [...JOBBI.tools, "cargo-llvm-cov"] : JOBBI.tools, base };
}

const REPOS: Partial<Record<string, (argv: string[]) => Listed | undefined>> = { "davehylde/pibbi": pibbi, "weareworkadvisor/jobbi": jobbi };

/** The list entry of the job `argv` in `repo` (owner/name), or nothing: it may not move. */
export function listed(repo: string, argv: string[]): Listed | undefined {
	let words = argv;
	if (words[0] === "timeout") {
		words = words.slice(words[1] === "-k" ? 3 : 1);
		if (!/^\d+(\.\d+)?[smh]?$/.test(words[0] ?? "") || (argv[1] === "-k" && !/^\d+(\.\d+)?[smh]?$/.test(argv[2] ?? ""))) return undefined;
		words = words.slice(1);
	}
	const entry = REPOS[repo.toLowerCase()];
	return entry && !argv.some((word) => SHELL.test(word)) ? entry(words) : undefined;
}

/** Whether the relative `path` is one `glob` names; a `*` stays within one folder or file name. */
export function matches(path: string, glob: string): boolean {
	const parts = path.split("/");
	const wanted = glob.split("/");
	return (
		parts.length === wanted.length &&
		parts.every((part, i) => part !== "." && part !== ".." && new RegExp(`^${wanted[i]!.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")}$`).test(part))
	);
}
