/**
 * The code a moved job runs on (spec #684): a commit of the working tree as it is, uncommitted and untracked files
 * included and ignored ones left out. It is made with a copy of the index and a temp object directory, so the caller's
 * index, refs, worktree and object store stay as they were. A tree that cannot be sent is a `Stays`.
 */
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

/** Why the job stays on this machine. */
export class Stays extends Error {}

const run = promisify(execFile);

/** The snapshot folders not yet discarded: they hold uncommitted files, so every exit discards them. */
const live = new Set<string>();
/** Aborted on such an exit: a git still running would write into them again. */
const exiting = new AbortController();
const discard = (tmp: string) => {
	if (!live.delete(tmp)) return;
	// A git killed inside a write may still finish it. When a file is renamed under it, rmSync can leave the folder
	// and return without an error, whatever its maxRetries.
	const until = Date.now() + 5000;
	do {
		try {
			rmSync(tmp, { recursive: true, force: true });
		} catch {} // tried again
	} while (existsSync(tmp) && Date.now() < until && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20));
	if (existsSync(tmp)) console.error(`heavy: could not remove ${tmp}, a copy of your code with uncommitted files: delete it`);
};
process.on("exit", () => {
	if (!live.size) return;
	exiting.abort();
	for (const tmp of live) discard(tmp);
});

export async function git(root: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
	const { stdout } = await run("git", ["-c", "core.quotePath=false", "-c", "core.hooksPath=/dev/null", "-C", root, ...args], { env, maxBuffer: 1 << 28, signal: exiting.signal, killSignal: "SIGKILL" });
	return stdout;
}

const tryGit = (root: string, args: string[]) => git(root, args).then((out) => out.trim(), () => undefined);

/** Where git is told to look elsewhere than the folder says, as inside a hook. */
const REDIRECTS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"];

/** The root of the checkout around `cwd`. */
export async function checkoutRoot(cwd: string): Promise<string> {
	const set = REDIRECTS.find((name) => process.env[name]);
	if (set) throw new Stays(`${set} is set`);
	const root = await tryGit(cwd, ["rev-parse", "--show-toplevel"]);
	if (!root) throw new Stays("not in a git repo");
	return root;
}

/** The default branch of origin as a ref, when it is known here. */
async function originBranch(root: string): Promise<string | undefined> {
	const head = await tryGit(root, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
	for (const ref of [head, "refs/remotes/origin/main", "refs/remotes/origin/master"])
		if (ref && (await tryGit(root, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]))) return ref;
	return undefined;
}

const SECRET = /^\.env(\..*)?$/;
const EXAMPLES = new Set([".env.example", ".env.default", ".env.sample", ".env.template"]);
const secret = (path: string) => SECRET.test(basename(path)) && !EXAMPLES.has(basename(path));

export interface Snapshot {
	commit: string;
	/** The default branch of origin, sent along. */
	branch: string | undefined;
	/** What git needs to see the commit. */
	env: NodeJS.ProcessEnv;
	dispose(): void;
}

export async function snapshot(root: string): Promise<Snapshot> {
	if ((await tryGit(root, ["config", "--bool", "core.sparseCheckout"])) === "true") throw new Stays("a sparse checkout");
	for (const line of (await git(root, ["ls-files", "-v", "-z"])).split("\0")) {
		if (line.startsWith("S ")) throw new Stays("skip-worktree entries in the index");
		if (/^[a-z] /.test(line)) throw new Stays("assume-unchanged entries in the index");
	}
	if (!(await tryGit(root, ["rev-parse", "-q", "--verify", "HEAD"]))) throw new Stays("a git repo without a commit");
	const [index, objects] = (await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index", "--git-path", "objects"])).trim().split("\n");

	const tmp = mkdtempSync(join(tmpdir(), "heavy-away-"));
	live.add(tmp);
	const dispose = () => discard(tmp);
	try {
		const copy = join(tmp, "index");
		if (existsSync(index!)) {
			const { atime, mtime } = statSync(index!);
			copyFileSync(index!, copy);
			utimesSync(copy, atime, mtime); // git reads again what changed as late as the index was written
		}
		mkdirSync(join(tmp, "objects"));
		const env = {
			...process.env,
			GIT_INDEX_FILE: copy,
			GIT_OBJECT_DIRECTORY: join(tmp, "objects"),
			GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
			GIT_AUTHOR_NAME: "heavy",
			GIT_AUTHOR_EMAIL: "heavy@localhost",
			GIT_COMMITTER_NAME: "heavy",
			GIT_COMMITTER_EMAIL: "heavy@localhost",
		};
		const said = async (args: string[]) => (await git(root, args, env)).trim();
		await said(["add", "-A"]).catch((error: { stderr?: string }) => {
			throw new Stays(`git add failed: ${error.stderr?.trim().split("\n").find((l) => /^(error|fatal)/.test(l)) ?? ""}`);
		});
		const tree = await said(["write-tree"]);
		// Judged on what was written, not on the folder.
		for (const entry of (await said(["ls-tree", "-r", "-z", tree])).split("\0").filter(Boolean)) {
			const [mode] = entry.split(" ", 1);
			const path = entry.slice(entry.indexOf("\t") + 1);
			if (mode === "160000") throw new Stays("submodules or nested repos in the tree");
			if (secret(path)) throw new Stays(`${path}: no .env file is sent`);
		}
		const commit = await said(["commit-tree", tree, "-p", "HEAD", "-m", "heavy"]);
		// The commits not on origin travel too, and what they added and later removed.
		const branch = await originBranch(root);
		const added = await said(["log", "--format=", "--name-only", "-z", "--no-renames", "--diff-merges=separate", "--diff-filter=AM", commit, ...(branch ? ["--not", branch] : [])]);
		const sent = added.split(/[\0\n]/).find((path) => path && secret(path));
		if (sent) throw new Stays(`${sent} is in a commit that is not on origin: no .env file is sent`);
		return { commit, branch, env, dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}
