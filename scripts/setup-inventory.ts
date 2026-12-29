/** What the setup has, from its files: skills, prompts, agent types, extensions, guards and MD files. */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { agentDirPath } from "../extensions/settings-file.ts";

/** The Pibbi this script is part of. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const read = (file: string): string => {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return "";
	}
};
const list = (dir: string): string[] => {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
};
const isDir = (path: string) => {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
};
/** A file's text without its frontmatter: what is sent when it is used. */
export const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

/** Skill directories at or below `dir`, symlinked ones included, by directory name. */
function skillsIn(dir: string, out: Map<string, string>, depth = 0): void {
	if (existsSync(join(dir, "SKILL.md"))) {
		out.set(basename(dir), join(dir, "SKILL.md"));
		return;
	}
	for (const name of list(dir)) {
		const path = join(dir, name);
		if (name === "node_modules" || !isDir(path)) continue;
		if (existsSync(join(path, "SKILL.md"))) out.set(name, join(path, "SKILL.md"));
		else if (depth < 3) skillsIn(path, out, depth + 1);
	}
}

/** The `.md` files of `dirs`, by name. */
function markdownIn(dirs: string[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const dir of dirs) for (const file of list(dir)) if (file.endsWith(".md") && file !== "README.md") out.set(file.slice(0, -3), join(dir, file));
	return out;
}

/** What an extension's source says it registers. */
export type Extension = {
	tools: string[];
	commands: string[];
	guards: string[];
	/** Every way it acts leaves a trace: it registers named tools and commands and handles no event. */
	traced: boolean;
};

export function readExtension(files: string[]): Extension {
	const text = files.map(read).join("\n");
	const names = (pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((found) => found[1]))];
	const tools = names(/\bregisterTool\(\s*\{\s*name:\s*"([\w-]+)"/g);
	const commands = names(/\bregisterCommand\(\s*"([\w:-]+)"/g);
	const guards = names(/\b(?:recordGuard|blockCall|refuse)\(\s*(?:pi,\s*)?"([a-z0-9-]+)"/g);
	const registrations = text.match(/\bregister(Tool|Command)\(/g)?.length ?? 0;
	const traced = registrations > 0 && registrations === tools.length + commands.length && !/\.on\(|registerShortcut|registerProvider/.test(text);
	return { tools, commands, guards, traced };
}

/** The source files of an extension: its file, or all of its directory when it is an `index`. */
function sourcesOf(entry: string): string[] {
	if (basename(entry).replace(/\.\w+$/, "") !== "index") return [entry];
	const dir = dirname(entry);
	try {
		return readdirSync(dir, { recursive: true, encoding: "utf8" })
			.filter((file) => /\.(ts|js|mjs)$/.test(file) && !file.includes("node_modules"))
			.map((file) => join(dir, file));
	} catch {
		return [];
	}
}

/** An extension's name: its package's, its directory's or its file's. */
function extensionName(entry: string): string {
	const parts = entry.replace(/^\.\//, "").split("/");
	if (parts[0] === "node_modules") return parts[1].startsWith("@") ? parts[2] : parts[1];
	if (parts[0] === "vendor") return parts[1];
	const file = basename(entry).replace(/\.\w+$/, "");
	return file === "index" ? basename(dirname(entry)) : file;
}

export type Inventory = {
	skills: Map<string, string>;
	prompts: Map<string, string>;
	agents: Map<string, string>;
	extensions: Map<string, Extension>;
	guards: string[];
};

/** `repos` are the main checkouts whose own skills, prompts and agent types count too. */
export function inventory(repos: string[]): Inventory {
	const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
	const manifest: { pi?: { extensions?: string[]; skills?: string[] } } = JSON.parse(read(join(ROOT, "package.json")));
	const skills = new Map<string, string>();
	const roots = [join(ROOT, "skills"), join(ROOT, "node_modules", "pi-btw", "skills"), ...(manifest.pi?.skills ?? []).map((entry) => join(ROOT, entry))];
	for (const dir of new Set([...roots, join(homedir(), ".agents", "skills"), join(agentDir, "skills"), ...repos.flatMap((repo) => [join(repo, ".pi", "skills"), join(repo, ".agents", "skills")])])) skillsIn(dir, skills);

	const extensions = new Map<string, Extension>();
	const entries = (manifest.pi?.extensions ?? []).map((entry) => [extensionName(entry), join(ROOT, entry)]);
	for (const file of list(join(agentDir, "extensions"))) {
		const path = join(agentDir, "extensions", file);
		const entry = isDir(path) ? join(path, "index.ts") : path;
		if (/\.(ts|js|mjs)$/.test(entry) && existsSync(entry)) entries.push([extensionName(entry), entry]);
	}
	for (const [name, entry] of entries) extensions.set(name, readExtension(sourcesOf(entry)));

	const guards = new Set<string>([...extensions.values()].flatMap((extension) => extension.guards));
	for (const top of ["extensions", "vendor"]) {
		const files = readdirSync(join(ROOT, top), { recursive: true, encoding: "utf8" });
		for (const guard of readExtension(files.filter((file) => /\.(ts|js|mjs)$/.test(file) && !file.includes("node_modules")).map((file) => join(ROOT, top, file))).guards) guards.add(guard);
	}

	return {
		skills,
		prompts: markdownIn([join(ROOT, "prompts"), join(agentDir, "prompts"), ...repos.map((repo) => join(repo, ".pi", "prompts"))]),
		agents: markdownIn([join(ROOT, "agents"), join(agentDir, "agents"), ...repos.map((repo) => join(repo, ".pi", "agents"))]),
		extensions,
		guards: [...guards],
	};
}

/** Skill, prompt and agent files are parts of their own, and changelogs are no setup. */
const NOT_A_DOC = /(^|\/)(SKILL\.md|CHANGELOG\.md)$|(^|\/)(changelog\.d|node_modules|vendor)\/|^(prompts|agents)\//;

/** Whether `path` is `root` or lies below it. */
export const within = (path: string, root: string): boolean => path === root || path.startsWith(root + sep);

/**
 * The name of an MD file, the same for every copy of it: a worktree's and the installed Pibbi's count as the
 * repo's, a link as what it links to.
 */
export function mdName(path: string, repos: string[]): string {
	let real = path;
	try {
		real = realpathSync(path);
	} catch {
		// gone, such as a removed worktree's file
	}
	const installed = /\/\.pi\/agent\/git\/[^/]+\/[^/]+\/([^/.]+)(?:\.[^/]*)?\/(.+)$/.exec(real) ?? /\/repos\/([^/.]+)(?:\.[^/]*)?\/(.+)$/.exec(real);
	if (installed) return `${installed[1]}/${installed[2]}`;
	const repo = repos.filter((root) => within(real, root)).sort((a, b) => b.length - a.length)[0];
	if (repo) return `${basename(repo)}/${real.slice(repo.length + 1)}`;
	return real.startsWith(homedir() + sep) ? `~${real.slice(homedir().length)}` : real;
}

/** The MD files of the repos and the global ones, by name, with each file's size in characters. */
export function markdownFiles(repos: string[]): Map<string, number> {
	const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
	const files = [join(agentDir, "AGENTS.md"), join(homedir(), ".agents", "AGENTS.md")];
	for (const repo of repos) {
		try {
			const tracked = execFileSync("git", ["-C", repo, "ls-files", "-z", "*.md"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
			files.push(...tracked.split("\0").filter((file) => file && !NOT_A_DOC.test(file)).map((file) => resolve(repo, file)));
		} catch {
			// not a repo any more
		}
	}
	const out = new Map<string, number>();
	for (const file of files) if (existsSync(file)) out.set(mdName(file, repos), read(file).length);
	return out;
}
