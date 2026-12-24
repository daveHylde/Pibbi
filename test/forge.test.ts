import { tmpDir } from "./sandbox.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { type Gitea, noDocker, SSH_HOST, SSH_PORT, startGitea } from "./gitea.ts";

// `forge` on a real Gitea: each test runs it as its callers do and looks at the answer and at the Gitea afterwards.
describe("forge on Gitea", { skip: noDocker }, () => {
	let gitea: Gitea;
	let work: string; // a clone's stand-in whose origin is tester/work over HTTP
	before(async () => {
		gitea = await startGitea();
		work = await gitea.repo("work");
	});
	after(() => gitea?.stop());

	const forge = (args: string[], { cwd = work, input = "", env = gitea.env } = {}) =>
		spawnSync("forge", args, { cwd, env, input, encoding: "utf8", timeout: 60_000 });
	/** A call that works: its output without the last newline. */
	const ok = (args: string[], options?: Parameters<typeof forge>[1]) => {
		const done = forge(args, options);
		assert.equal(done.status, 0, `forge ${args.join(" ")}: ${done.stderr}`);
		return done.stdout.replace(/\n$/, "");
	};
	/** A call that fails: what it says. */
	const fails = (args: string[], options?: Parameters<typeof forge>[1]) => {
		const done = forge(args, options);
		assert.notEqual(done.status, 0, `forge ${args.join(" ")}: ${done.stdout}`);
		assert.equal(done.stdout, "");
		return done.stderr;
	};
	const json = (args: string[], options?: Parameters<typeof forge>[1]) => JSON.parse(ok(args, options));
	const number = (url: string) => url.split("/").pop()!.split("#")[0];
	const create = (title: string, ...more: string[]) => number(ok(["issue", "create", "--title", title, "--body", "b", ...more]));
	const label = (name: string) => ok(["label", "create", name]);

	test("given a Gitea remote, when an issue is created, labelled, commented on and closed, then reading it shows all of it", () => {
		ok(["label", "create", "bug", "--color", "FF0000", "--description", "It is broken"]);
		label("ready-for-agent");
		const url = ok(["issue", "create", "--title", "- a dash", "--body-file", "-", "--label", "bug"], { input: "- one\n- two\n" });
		assert.equal(url, `${gitea.url}/tester/work/issues/${number(url)}`);
		const n = number(url);
		assert.equal(ok(["issue", "edit", n, "--add-label", "ready-for-agent"]), url);
		assert.match(ok(["issue", "comment", n, "--body", "- first"]), new RegExp(`^${url}#issuecomment-\\d+$`));
		const file = path.join(tmpDir("body-"), "c.md");
		fs.writeFileSync(file, "second");
		ok(["issue", "comment", url, "-F", file]);
		ok(["issue", "close", n, "--comment", "done", "--reason", "completed"]);

		const issue = json(["issue", "view", n, "--json", "number,title,body,state,url,labels,comments,author,assignees,createdAt,updatedAt,closedAt"]);
		assert.deepEqual(
			{ ...issue, labels: issue.labels.map((l: any) => [l.name, l.color, l.description]), comments: issue.comments.map((c: any) => [c.author.login, c.body]) },
			{
				number: Number(n),
				title: "- a dash",
				body: "- one\n- two\n",
				state: "CLOSED",
				url,
				labels: [["bug", "ff0000", "It is broken"], ["ready-for-agent", "ededed", ""]],
				comments: [["tester", "- first"], ["tester", "second"], ["tester", "done"]],
				author: { login: "tester" },
				assignees: [],
				createdAt: issue.createdAt,
				updatedAt: issue.updatedAt,
				closedAt: issue.closedAt,
			},
		);
		assert.match(issue.closedAt, /^\d{4}-\d\d-\d\dT/);
		assert.equal(ok(["issue", "view", n, "--json", "state", "-q", ".state"]), "CLOSED");

		const text = ok(["issue", "view", n]);
		assert.match(text, /^title:\t- a dash\nstate:\tCLOSED\nauthor:\ttester\nlabels:\tbug, ready-for-agent\ncomments:\t3\nassignees:\t\nnumber:\t\d+\n--\n- one\n- two/);
		assert.match(ok(["issue", "view", n, "--comments"]), /author:\ttester\n--\n- first\n--\n.*second/s);
	});

	test("an issue is edited, assigned, reopened and closed again", () => {
		label("old");
		label("new");
		const n = create("before", "--label", "old", "--assignee", "@me");
		const view = () => json(["issue", "view", n, "--json", "title,body,labels,assignees,state,closedAt,comments"]);
		assert.deepEqual(view().assignees, [{ login: "tester" }]);
		ok(["issue", "edit", n, "--title", "after", "--body", "- changed", "--add-label", "new", "--remove-label", "old", "--remove-assignee", "@me", "--add-assignee", "reviewer"]);
		ok(["issue", "close", n]);
		ok(["issue", "reopen", n, "--comment", "again"]);
		const issue = view();
		assert.deepEqual(
			[issue.title, issue.body, issue.state, issue.closedAt, issue.labels.map((l: any) => l.name), issue.assignees, issue.comments.map((c: any) => c.body)],
			["after", "- changed", "OPEN", null, ["new"], [{ login: "reviewer" }], ["again"]],
		);
		ok(["issue", "edit", n, "--remove-label", "new", "--body-file", "-"], { input: "from stdin" });
		assert.deepEqual([view().body, view().labels], ["from stdin", []]);
	});

	test("given a label that does not exist, when it is added, then the command fails and the issue is unchanged", () => {
		label("here");
		const n = create("untouched");
		const before = ok(["issue", "view", n, "--json", "title,body,labels,updatedAt"]);
		assert.match(fails(["issue", "edit", n, "--title", "x", "--add-label", "here,nope"]), /label "nope" not found/);
		assert.match(fails(["issue", "edit", n, "--remove-label", "nope"]), /"nope" not found/);
		assert.equal(ok(["issue", "view", n, "--json", "title,body,labels,updatedAt"]), before);
		assert.match(fails(["issue", "create", "--title", "never made", "--body", "b", "--label", "nope"]), /"nope" not found/);
		assert.ok(!ok(["issue", "list", "--state", "all", "--json", "title", "-L", "1000"]).includes("never made"));
	});

	test("labels are created once, changed with --force, listed and searched", () => {
		label("lock:db");
		assert.match(fails(["label", "create", "LOCK:db"]), /already exists.*--force/);
		ok(["label", "create", "Lock:db", "--force", "--color", "#00ff00", "-d", "the database"]);
		const found = json(["label", "list", "--search", "lock:", "--json", "name,color,description"]);
		assert.deepEqual(found, [{ name: "lock:db", color: "00ff00", description: "the database" }]);
		assert.match(ok(["label", "list"]), /^lock:db\tthe database\t#00ff00$/m);
	});

	test("a list filtered on two labels gives only issues with both, by state", () => {
		for (const name of ["a", "b"]) label(name);
		const both = create("both", "-l", "a", "-l", "b");
		create("only a", "-l", "a");
		const closed = create("closed both", "-l", "a,b");
		ok(["issue", "close", closed]);
		const titles = (...args: string[]) => json(["issue", "list", "--json", "title", ...args]).map((i: any) => i.title);
		assert.deepEqual(titles("--label", "a", "--label", "B"), ["both"]);
		assert.deepEqual(titles("--label", "a,b", "--state", "all"), ["closed both", "both"]);
		assert.deepEqual(titles("--label", "a,b", "--state", "closed"), ["closed both"]);
		assert.deepEqual(titles("--label", "nope"), []);
		assert.equal(ok(["issue", "list", "--label", "a,b", "--json", "number", "--jq", ".[].number"]), both);
		assert.match(ok(["issue", "list", "--label", "a,b"]), new RegExp(`^${both}\\tOPEN\\tboth\\ta, b\\t\\d{4}-`));
		assert.deepEqual(titles("--search", "BOTH closed in:title", "--state", "all"), ["closed both"]);
		assert.deepEqual(titles("--search", "only"), ["only a"]);
		assert.match(fails(["issue", "list", "--search", "is:open x"]), /--search.*is:open/);
	});

	test("lists are complete past one page", async () => {
		const many = await gitea.repo("many");
		for (let i = 1; i <= 55; i++) {
			await gitea.api("POST", "/repos/tester/many/issues", { title: `issue ${i}` });
			await gitea.api("POST", "/repos/tester/many/labels", { name: `label ${i}`, color: "000000" });
		}
		const count = (...args: string[]) => json([...args], { cwd: many }).length;
		assert.equal(count("issue", "list", "--limit", "1000", "--json", "number"), 55);
		assert.equal(count("issue", "list", "--json", "number"), 30);
		assert.equal(count("label", "list", "--limit", "1000", "--json", "name"), 55);
		// A label past the first page of labels is found.
		ok(["issue", "edit", "1", "--add-label", "label 55"], { cwd: many });
	});

	test("an organisation's labels are known to its repositories", async () => {
		await gitea.api("POST", "/orgs", { username: "team" });
		await gitea.api("POST", "/orgs/team/repos", { name: "r", auto_init: true });
		await gitea.api("POST", "/orgs/team/labels", { name: "shared", color: "#000000" });
		ok(["issue", "create", "-R", "team/r", "--title", "t", "--body", "b", "--label", "shared"]);
		assert.deepEqual(json(["issue", "list", "-R", "team/r", "--json", "labels", "-q", "[.[].labels[].name]"]), ["shared"]);
	});

	test("the remote picks the Gitea over SSH too, also when the SSH host or port differs from the web address", async () => {
		const port = new URL(gitea.url).port;
		for (const [name, remote] of [
			["ssh-url", `ssh://git@${SSH_HOST}:${SSH_PORT}/tester/ssh-url.git`],
			["scp", `git@${SSH_HOST}:tester/scp.git`],
			["web-host", `ssh://git@127.0.0.1:${SSH_PORT}/tester/web-host.git`],
			["no-suffix", `${gitea.url}/tester/no-suffix`],
		]) {
			const cwd = await gitea.repo(name, () => remote);
			assert.equal(ok(["issue", "create", "-t", name, "-b", "b"], { cwd }), `${gitea.url}/tester/${name}/issues/1`, `${remote} ${port}`);
		}
		// Another port of that SSH host is not this Gitea.
		const other = await gitea.repo("other-port", () => `ssh://git@${SSH_HOST}:1/tester/other-port.git`);
		assert.match(fails(["issue", "list"], { cwd: other }), /no tea login for git\.ssh\.test/);
		// Nor is an SSH host for a repository no login's Gitea has: the login cannot be told from it.
		const absent = await gitea.repo("absent-here", () => `ssh://git@${SSH_HOST}:${SSH_PORT}/tester/absent.git`);
		// The Gitea whose SSH address it is has a login, so the repository is what is missing.
		const said = fails(["issue", "list"], { cwd: absent });
		assert.ok(said.includes(`tester/absent not found on git.ssh.test:2222 (${gitea.url}, tea login tester)`), said);
		assert.doesNotMatch(said, /no tea login|tea login add/);
	});

	test("an explicit repo argument with a host wins over the remote", () => {
		const github = tmpDir("gh-remote-");
		execFileSync("git", ["init", "-q", github], { timeout: 60_000 });
		execFileSync("git", ["-C", github, "remote", "add", "origin", "https://github.com/o/r.git"], { timeout: 60_000 });
		const host = new URL(gitea.url).host;
		const url = ok(["issue", "create", "-R", `${host}/tester/work`, "-t", "from elsewhere", "-b", "b"], { cwd: github });
		assert.equal(json(["issue", "view", url, "--json", "title"], { cwd: github }).title, "from elsewhere");
		assert.equal(json(["issue", "view", number(url), `--repo=${gitea.url}/tester/work`, "--json", "title"], { cwd: github }).title, "from elsewhere");
		assert.equal(json(["issue", "view", number(url), "-R", `git@${SSH_HOST}:tester/work.git`, "--json", "title"], { cwd: github }).title, "from elsewhere");
		// Without a host, in a Gitea repo, it is that Gitea's repository.
		assert.equal(json(["issue", "view", number(url), "-R", "tester/work", "--json", "title"]).title, "from elsewhere");
	});

	test("a failed request gives a non-zero exit code and the reason, also where tea exits 0", () => {
		assert.match(fails(["issue", "view", "999"]), /HTTP 404.*issue does not exist/s);
		assert.match(fails(["issue", "list", "-R", "tester/nothing"]), /HTTP 404/);
		assert.match(fails(["issue", "edit", "1", "--add-assignee", "nobody-here"]), /nobody-here/);
		assert.match(fails(["issue", "view", "one"]), /not an issue number.*one/);
		assert.match(fails(["issue", "view"]), /issue number/);
		assert.match(fails(["issue", "create", "--body", "b"]), /--title/);
		assert.match(fails(["issue", "comment", "1"]), /--body/);
	});

	test("an uncovered command, option or field fails and names itself", () => {
		assert.match(fails(["pr", "lock", "1"]), /`forge pr lock[^`]*` is not covered on Gitea/);
		assert.match(fails(["issue", "transfer", "1"]), /issue transfer/);
		assert.match(fails(["issue", "create", "-t", "t", "-b", "b", "--milestone", "1"]), /--milestone/);
		assert.match(fails(["issue", "view", "1", "--web"]), /--web/);
		assert.match(fails(["issue", "close", "1", "--reason", "not planned"]), /not planned/);
		assert.match(fails(["issue", "view", "1", "--json", "title,milestone"]), /milestone/);
		assert.match(fails(["label", "list", "--json", "isDefault"]), /isDefault/);
		assert.match(fails(["issue", "list", "--state", "merged"]), /merged/);
		assert.match(fails(["issue", "list", "--limit"]), /--limit needs a value/);
		assert.match(fails(["issue", "view", "1", "2"]), /argument.*2/);
		assert.match(fails(["issue", "view", "1", "-q", ".title"]), /--jq.*--json/);
		assert.match(fails(["issue", "view", "1", "--json", "title", "-q", ".["]), /jq/);
		assert.match(fails(["issue", "list", "--limit", "0"]), /--limit 0: not a positive number/);
		assert.match(fails(["label", "create"]), /label create needs a name/);
	});

	test("a host without a login fails, names the host and says how to add the login", () => {
		const cwd = tmpDir("unknown-host-");
		execFileSync("git", ["init", "-q", cwd], { timeout: 60_000 });
		execFileSync("git", ["-C", cwd, "remote", "add", "origin", "https://git.nowhere.test/o/r.git"], { timeout: 60_000 });
		const said = fails(["issue", "list"], { cwd });
		assert.match(said, /no tea login for git\.nowhere\.test/);
		assert.match(said, /tea login add --url https:\/\/git\.nowhere\.test/);
		assert.match(fails(["issue", "list", "-R", "git.nowhere.test/o/r"]), /tea login add/);
	});

	test("a failing tea login list is said, with what tea said", () => {
		const dir = tmpDir("tea-fails-");
		fs.writeFileSync(path.join(dir, "tea"), "#!/bin/sh\necho broken config >&2\nexit 1\n", { mode: 0o755 });
		assert.match(fails(["issue", "list"], { env: { ...gitea.env, PATH: `${dir}:${gitea.env.PATH}` } }), /tea login list: broken config/);
	});

	test("no token shows in arguments or output", () => {
		const dir = tmpDir("tea-shim-");
		const log = path.join(dir, "args");
		const real = execFileSync("sh", ["-c", "command -v tea"], { env: gitea.env, encoding: "utf8", timeout: 60_000 }).trim();
		fs.writeFileSync(path.join(dir, "tea"), `#!/bin/sh\necho "$@" >>"${log}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
		const env = { ...gitea.env, PATH: `${dir}:${gitea.env.PATH}` };
		const said = [
			["issue", "create", "-t", "secretive", "-b", "body", "--assignee", "@me"],
			["issue", "list", "--json", "number,title"],
			["issue", "view", "999"],
			["label", "list"],
		].map((args) => {
			const done = forge(args, { env });
			return done.stdout + done.stderr;
		});
		const seen = fs.readFileSync(log, "utf8") + said.join("");
		assert.match(seen, /api --login/);
		for (const token of Object.values(gitea.tokens)) assert.ok(!seen.includes(token));
	});
});
