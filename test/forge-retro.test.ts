/**
 * Retro on a throwaway Gitea (ticket #600): the automatic retro's script as the dispatcher and the card session run it,
 * and the commands `prompts/retro.md` gives a session, run as it gives them. GitHub is a fake `gh` on PATH, the models a
 * fake `pi`; Gitea, `forge` and tea are real.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = path.join(ROOT, "scripts/retro-check.ts");
const FORGE = path.join(ROOT, "scripts/bin/forge");

const START = "2026-12-22T08:00:00Z";
const later = (minutes: number) => new Date(Date.parse(START) + minutes * 60_000).toISOString();
const BROKEN = { detail: "wt switch --create x", error: "error: cannot lock ref refs/heads/x Command exited with code 1" };
const HUB_NOTE = { number: 7, title: "The hub snag", body: "**Kind:** doc\n**Seen:** 1\n\nFrom GitHub.", labels: [{ name: "needs-triage" }] };
const PROPOSAL = { title: "Refresh the lock", kind: "tool", problems: [], what: "Remove stale locks.", cause: "A killed run leaves it.", fix: "Check the age.", risk: "A live lock.", numbers: "2 failed calls", number: "lock failures", gain: { hours: 1, tokens: 0, from: "2 failed calls" } };

interface Issue {
	number: number;
	title: string;
	body: string;
	state: string;
	labels: { name: string }[];
}

describe("retro on Gitea", { skip: noDocker }, () => {
	let gitea: Gitea;
	let dir: string;
	let env: NodeJS.ProcessEnv;
	/** Primary checkouts under ~/repos: the Gitea repo `tester/app` and GitHub's `o/x`. */
	let app: string;
	let hub: string;
	/** The Gitea repo's name in the stores and after `-R`. */
	let name: string;

	const checkout = (folder: string, remote: string) => {
		const at = path.join(dir, "home", "repos", folder);
		fs.mkdirSync(at, { recursive: true });
		for (const args of [["init", "-q"], ["remote", "add", "origin", remote]]) assert.equal(spawnSync("git", args, { cwd: at, env, timeout: 60_000 }).status, 0);
		return at;
	};

	before(async () => {
		gitea = await startGitea();
		await gitea.repo("app");
		// An organisation of the login's, with a repository of its own.
		await gitea.api("POST", "/orgs", { username: "acme" });
		await gitea.api("POST", "/orgs/acme/repos", { name: "tool", auto_init: true });
		name = `${new URL(gitea.url).host}/tester/app`;
		dir = tmpDir("forge-retro-");
		for (const d of ["bin", "agent", "home/repos"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "bin", "pi"),
			`#!/usr/bin/env bash
n=$(ls "${dir}"/call-* 2>/dev/null | wc -l); n=$((n + 1))
printf '%s\\0' "$@" >"${dir}/call-$n"
cat >>"${dir}/call-$n"
[ -f "${dir}/reply-$n" ] || { echo "usage limit" >&2; exit 1; }
cat "${dir}/reply-$n"
`,
			{ mode: 0o755 },
		);
		// GitHub: one note, #7 of o/x, in `gh search issues`' shape and, for forge's REST read, in the API's.
		fs.writeFileSync(path.join(dir, "notes.json"), JSON.stringify([{ ...HUB_NOTE, repository: { nameWithOwner: "o/x" } }]));
		fs.writeFileSync(path.join(dir, "rest.json"), JSON.stringify({ ...HUB_NOTE, state: "open", html_url: "https://github.com/o/x/issues/7" }));
		fs.writeFileSync(
			path.join(dir, "bin", "gh"),
			`#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${dir}/gh.log"
case "$1 $2" in
  "api user") echo o ;;
  "api user/orgs") : ;;
  "search issues") cat "${dir}/notes.json" ;;
  "api repos/{owner}/{repo}/issues/7") cat "${dir}/rest.json" ;;
  "api graphql") echo '{"data":{"repository":{"issueFields":{"nodes":[]}}}}' ;;
  "issue list") echo '[]' ;;
  "issue edit"|"issue create"|"label create") cat >/dev/null ;;
  "repo view") echo '{"nameWithOwner":"o/x"}' ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`,
			{ mode: 0o755 },
		);
		env = {
			...gitea.env,
			PATH: [path.join(dir, "bin"), gitea.env.PATH].join(path.delimiter),
			HOME: path.join(dir, "home"),
			XDG_STATE_HOME: path.join(dir, "state"),
			PI_CODING_AGENT_DIR: path.join(dir, "agent"),
		};
		app = checkout("app", `${gitea.url}/tester/app.git`);
		hub = checkout("x", "git@github.com:o/x.git");
		checkout("tool", `${gitea.url}/acme/tool.git`);
		fs.writeFileSync(path.join(dir, "agent", "settings.json"), JSON.stringify({ pibbi: { retroRepos: [name, `${new URL(gitea.url).host}/acme/tool`, "o/x"] } }));
		// Where the sessions the stats name ran: one that only worked, and one that failed.
		const logs = path.join(dir, "agent", "sessions", "app");
		fs.mkdirSync(logs, { recursive: true });
		for (const id of ["w", "s1"]) fs.writeFileSync(path.join(logs, `2026-12-22T08-00-00-000Z_${id}.jsonl`), `${JSON.stringify({ type: "session", id, cwd: app })}\n`);
	});
	after(() => gitea?.stop());

	const run = (command: string, args: string[], cwd: string, extra: NodeJS.ProcessEnv = {}) => {
		const r = spawnSync(command, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", input: "", timeout: 120_000 });
		return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
	};
	const at = (minutes: number) => ({ DISPATCH_NOW: String(Date.parse(later(minutes)) / 1000) });
	const retro = (minutes: number, verb: string, checkoutDir: string, ...more: string[]) =>
		run(process.execPath, ["--experimental-strip-types", SCRIPT, verb, "--state", path.join(dir, "retro.json"), "--checkout", checkoutDir, ...more], checkoutDir, at(minutes));
	const answer = (minutes: number, ...words: string[]) =>
		run(process.execPath, ["--experimental-strip-types", SCRIPT, "answer", "--state", path.join(dir, "retro.json"), "--home", name, ...words], "/", at(minutes));
	const state = () => JSON.parse(fs.readFileSync(path.join(dir, "retro.json"), "utf8"));
	const fresh = (values: object = {}) => {
		fs.writeFileSync(path.join(dir, "retro.json"), JSON.stringify({ since: Date.parse(START), handled: {}, history: [], ...values }));
		for (const f of fs.readdirSync(dir)) if (/^(call|reply)-|^gh\.log$/.test(f)) fs.rmSync(path.join(dir, f));
		fs.writeFileSync(path.join(dir, "agent", "pibbi-stats.jsonl"), `${JSON.stringify({ ts: later(1), session: "w", kind: "tool", name: "bash" })}\n`);
	};
	const reply = (...answers: object[]) => answers.forEach((a, i) => fs.writeFileSync(path.join(dir, `reply-${i + 1}`), JSON.stringify(a)));
	const prompts = () => fs.readdirSync(dir).filter((f) => f.startsWith("call-")).sort().map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
	const gh = () => (fs.existsSync(path.join(dir, "gh.log")) ? fs.readFileSync(path.join(dir, "gh.log"), "utf8") : "");
	const forge = (...args: string[]) => {
		const r = run(FORGE, args, app);
		assert.equal(r.code, 0, `forge ${args.join(" ")}: ${r.err}`);
		return r.out;
	};
	const issues = () => gitea.api<Issue[]>("GET", "/repos/tester/app/issues?type=issues&state=all");
	const labels = (issue: Issue) => issue.labels.map((l) => l.name).sort();

	/** The command of `prompts/retro.md` that starts so, its placeholders filled in, run in a shell. */
	const snippet = (start: string, values: Record<string, string>, cwd: string) => {
		const text = fs.readFileSync(path.join(ROOT, "prompts/retro.md"), "utf8");
		const found = [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).find((c) => c.startsWith(start));
		assert.ok(found, `no command in prompts/retro.md starts \`${start}\``);
		const command = Object.entries(values).reduce((c, [key, value]) => c.replaceAll(key, value), found);
		const r = run("bash", ["-c", command], cwd, { PATH: [path.join(ROOT, "scripts/bin"), env.PATH].join(path.delimiter) });
		assert.equal(r.code, 0, `${command}: ${r.err}`);
		return r.out;
	};

	test("the commands of /retro say where a note goes and who may write there, on both forges", () => {
		const view = JSON.parse(snippet("forge repo view", {}, app));
		assert.equal(view.url.replace(/^\w+:\/\//, ""), name);
		assert.equal(view.hasIssuesEnabled, true);
		assert.equal(view.viewerPermission, "ADMIN");
		assert.equal(view.nameWithOwner, "tester/app");
		// GitHub's repository, named from the Gitea checkout, is GitHub's.
		assert.equal(forge("repo", "view", "git@github.com:o/x.git", "--json", "nameWithOwner"), '{"nameWithOwner":"o/x"}');
		assert.match(gh(), /^repo view git@github\.com:o\/x\.git/m);
		assert.equal(forge("api", "user", "--jq", ".login"), "tester");
		assert.equal(forge("api", "user/orgs", "--jq", ".[].login"), "acme");
	});

	test("given a finding in a Gitea repo, when retro files it twice, then there is one note, seen twice", async () => {
		const file = path.join(dir, "note.md");
		const values = { "<repo>": name, "<two or three key words>": "stale lock", "<one line naming the snag>": "A stale lock blocks wt", "…": file };
		const body = "**Kind:** tool\n**Seen:** 1\n**Big:** no\n\nA stale lock blocks the next run.\n";
		const fileOnce = () => {
			snippet("forge label create needs-triage", values, app);
			const open = snippet("forge issue list -R <repo> --label needs-triage", values, app);
			if (!open) {
				assert.equal(snippet("forge issue list -R <repo> --state open --search", values, app), "[]");
				fs.writeFileSync(file, body);
				snippet("forge issue create -R <repo>", values, app);
				return;
			}
			const n = open.split(" ")[0];
			fs.writeFileSync(file, "## 2026-12-22\n\nMet again.\n");
			snippet("forge issue comment <n>", { ...values, "<n>": n }, app);
			fs.writeFileSync(file, body.replace("**Seen:** 1", "**Seen:** 2"));
			snippet("forge issue edit <n> -R <repo> --body-file", { ...values, "<n>": n }, app);
		};
		fileOnce();
		fileOnce();
		const found = await issues();
		assert.equal(found.length, 1);
		assert.match(found[0].body, /\*\*Seen:\*\* 2/);
		assert.deepEqual(labels(found[0]), ["needs-triage"]);

		// The automatic retro reads it, on Gitea, beside GitHub's note from a Gitea checkout.
		fresh();
		const checked = retro(61, "check", app);
		assert.equal(checked.out, "run", checked.err);
		assert.equal(checked.err, "");
		const number = found[0].number;
		reply({ ...PROPOSAL, repo: name, note: `${name}#${number}` }, { agree: true });
		const ran = retro(62, "run", app);
		assert.equal(ran.code, 0, ran.err);
		const offered = [.../<notes>\n([\s\S]*?)\n<\/notes>/.exec(prompts()[0])![1].matchAll(/^### (\S+)$/gm)].map((m) => m[1]);
		assert.deepEqual(offered.sort(), ["o/x#7", `${name}#${number}`].sort());
		const { suggestion } = state();
		assert.equal(suggestion.repo, name);
		assert.deepEqual(suggestion.priorities, ["Urgent", "High", "Medium", "Low"]);
		assert.match(suggestion.body, /\*\*Seen:\*\* 2/);

		// The Priority is the user's: none is picked for them.
		const unranked = answer(63, "yes");
		assert.equal(unranked.code, 1);
		assert.match(unranked.err, /pick a Priority: --priority Urgent \| High/);
		const said = answer(63, "yes", "--priority", "High");
		assert.equal(said.code, 0, said.err);
		assert.match(said.out, new RegExp(`the note is now the work: ${gitea.url}/tester/app/issues/${number}, Priority High`));
		const [work, ...others] = await issues();
		assert.deepEqual(others, []);
		assert.deepEqual(labels(work), ["priority:high", "ready-for-agent"]);
		assert.equal(work.title, "Refresh the lock");
		assert.deepEqual(state().changes, undefined, "a note with no measured friction is not measured");
	});

	test("friction in a Gitea checkout is filed there, and a note about a GitHub repo goes to GitHub", async () => {
		fresh();
		fs.writeFileSync(
			path.join(dir, "agent", "pibbi-stats.jsonl"),
			[1, 2].map((i) => `${JSON.stringify({ ts: later(i), session: "s1", kind: "tool_error", name: "bash", ...BROKEN })}\n`).join(""),
		);
		fs.writeFileSync(path.join(dir, "notes.json"), "[]");
		reply({ ...PROPOSAL, repo: name, problems: [1] }, { agree: true });
		assert.equal(retro(3, "run", app).code, 0);
		assert.match(prompts()[0], new RegExp(`- ${name} \\(~/repos/app\\)\n- [^\n]*/acme/tool \\(~/repos/tool\\)\n- o/x `));
		const said = answer(4, "yes", "--priority", "Low");
		assert.equal(said.code, 0, said.err);
		const created = (await issues()).find((i) => i.state === "open" && i.title === "Refresh the lock" && i.number !== 1)!;
		assert.match(said.out, new RegExp(`^created ${gitea.url}/tester/app/issues/${created.number}, Priority Low$`));
		assert.deepEqual(labels(created), ["priority:low", "ready-for-agent"]);
		assert.equal(state().changes[0].repo, name);
		assert.equal(retro(5, "repo-dir", app, "--repo", name).out, app);

		// The other way round: from the Gitea checkout, a note about the GitHub repo.
		fs.writeFileSync(path.join(dir, "notes.json"), JSON.stringify([{ ...HUB_NOTE, repository: { nameWithOwner: "o/x" } }]));
		fresh();
		reply({ ...PROPOSAL, repo: "o/x", note: "o/x#7" }, { agree: true });
		const before = (await issues()).length;
		assert.equal(retro(3, "run", app).code, 0);
		const hubSaid = answer(4, "yes");
		assert.equal(hubSaid.code, 0, hubSaid.err);
		assert.equal(hubSaid.out, "the note is now the work: https://github.com/o/x/issues/7");
		assert.match(gh(), /^issue edit 7 -R o\/x --title Refresh the lock/m);
		assert.equal((await issues()).length, before);
		assert.equal(retro(5, "repo-dir", app, "--repo", "o/x").out, hub);
	});

	test("a shipped change in a Gitea repo is measured from the PR that closed its issue", async () => {
		const made = await gitea.api<Issue>("POST", "/repos/tester/app/issues", { title: "Fix the lock", body: "It goes stale." });
		await gitea.api("POST", "/repos/tester/app/contents/fix.txt", { content: Buffer.from("fix").toString("base64"), new_branch: "fix" });
		const change = { title: "Fix the lock", repo: name, issue: made.number, kind: "tool", problems: [{ key: "bash|wt|x", name: "bash", what: "wt", error: "x", detail: "", count: 2, sessions: 1 }], next: 0 };
		fresh({ changes: [change] });
		const measure = () => run(process.execPath, ["--experimental-strip-types", SCRIPT, "measure", "--state", path.join(dir, "retro.json")], "/", { DISPATCH_NOW: String(Math.floor(Date.now() / 1000) + 9 * 86_400) });
		let r = measure();
		assert.equal(r.code, 0, r.err);
		assert.equal(state().changes.length, 1, "not shipped while the issue is open");

		const pr = await gitea.api<{ number: number; html_url: string }>("POST", "/repos/tester/app/pulls", { head: "fix", base: "main", title: "Fix it", body: `Fixes #${made.number}` });
		// Gitea says whether a new PR can merge a moment after it is made.
		for (let tries = 0; ; tries++) {
			try {
				await gitea.api("POST", `/repos/tester/app/pulls/${pr.number}/merge`, { Do: "squash" });
				break;
			} catch (error) {
				if (tries > 60) throw error;
				await new Promise((done) => setTimeout(done, 500));
			}
		}
		fresh({ changes: [change] });
		r = measure();
		assert.equal(r.code, 0, r.err);
		const comments = await gitea.api<{ body: string }[]>("GET", `/repos/tester/app/issues/${made.number}/comments`);
		assert.equal(comments.length, 1);
		assert.match(comments[0].body, new RegExp(`retro-measured[\\s\\S]*Shipped with ${pr.html_url}`));
		assert.equal(state().history[0].outcome, "too little data");

		// A crash before the state was saved posts no second result.
		fresh({ changes: [change] });
		assert.equal(measure().code, 0);
		assert.equal((await gitea.api<unknown[]>("GET", `/repos/tester/app/issues/${made.number}/comments`)).length, 1);
	});

	test("a checkout under ~/repos with no origin is passed over, and the notes of the others are still found", () => {
		// read before the others
		assert.equal(spawnSync("git", ["init", "-q", path.join(dir, "home", "repos", "a-local")], { env, timeout: 60_000 }).status, 0);
		fs.writeFileSync(path.join(dir, "notes.json"), JSON.stringify([{ ...HUB_NOTE, repository: { nameWithOwner: "o/x" } }]));
		fresh();
		const checked = retro(61, "check", app);
		assert.equal(checked.out, "run", checked.err);
		assert.equal(checked.err, "");
	});

	// Last: Gitea is gone afterwards.
	test("a Gitea that cannot be reached is said, and what was offered of its notes is kept", () => {
		spawnSync("docker", ["stop", "-t", "1", gitea.container], { env: { ...process.env, HOME: os.userInfo().homedir }, timeout: 60_000 });
		const kept = `${name}#1`;
		// GitHub has none: nothing about Gitea's notes is forgotten.
		fs.writeFileSync(path.join(dir, "notes.json"), "[]");
		fresh({ offered: { [kept]: 5 } });
		reply({ none: true, why: "ordinary" });
		const ran = retro(61, "run", app);
		assert.equal(ran.code, 0, ran.err);
		assert.match(ran.err, /the retro notes were not read: /);
		assert.deepEqual(state().offered, { [kept]: 5 });
		// From a GitHub checkout, GitHub's note is still read.
		fs.writeFileSync(path.join(dir, "notes.json"), JSON.stringify([{ ...HUB_NOTE, repository: { nameWithOwner: "o/x" } }]));
		fresh({ offered: { [kept]: 5 } });
		retro(62, "run", hub); // no model reply: the run fails, after it saved what it offered
		assert.deepEqual(Object.keys(state().offered).sort(), ["o/x#7", kept].sort());
	});
});
