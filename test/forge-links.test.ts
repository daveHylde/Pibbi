import { tmpDir } from "./sandbox.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { publishedSpec } from "../extensions/verify-gate/lib.ts";
import { type Gitea, noDocker, startGitea } from "./gitea.ts";

// Blocked-by, sub-issues and Priority on a real Gitea, through the options `gh` has for them.
describe("forge on Gitea: blockers, sub-issues and Priority", { skip: noDocker }, () => {
	let gitea: Gitea;
	let work: string;
	before(async () => {
		gitea = await startGitea();
		work = await gitea.repo("work");
		await gitea.repo("other");
		for (const name of ["bug", "priority:urgent", "priority:high", "priority:medium", "priority:low"]) ok(["label", "create", name]);
	});
	after(() => gitea?.stop());

	const forge = (args: string[]) => spawnSync("forge", args, { cwd: work, env: gitea.env, encoding: "utf8", timeout: 60_000 });
	const ok = (args: string[]) => {
		const done = forge(args);
		assert.equal(done.status, 0, `forge ${args.join(" ")}: ${done.stderr}`);
		return done.stdout.replace(/\n$/, "");
	};
	const fails = (args: string[]) => {
		const done = forge(args);
		assert.notEqual(done.status, 0, `forge ${args.join(" ")}: ${done.stdout}`);
		assert.equal(done.stdout, "");
		return done.stderr;
	};
	const view = (n: number, fields: string) => JSON.parse(ok(["issue", "view", String(n), "--json", fields]));
	const create = (title: string, ...more: string[]) => Number(ok(["issue", "create", "--title", title, "--body", "b", ...more]).split("/").pop());
	const blockers = (n: number): number[] => view(n, "blockedBy").blockedBy.nodes.map((i: any) => i.number);
	const tickets = (n: number): number[] => view(n, "subIssues").subIssues.nodes.map((i: any) => i.number);
	const labels = (n: number): string[] => view(n, "labels").labels.map((l: any) => l.name).sort();

	test("an issue URL that names no issue is refused", () => {
		const n = create("waits");
		assert.match(fails(["issue", "edit", String(n), "--add-blocked-by", `${gitea.url}/tester/work/issues/999`]), /not an issue of this Gitea/);
		assert.deepEqual(blockers(n), []);
	});

	test("blocked-by is set at creation and by an edit, read with closed blockers, and removed", () => {
		const first = create("first");
		const second = create("second");
		const third = create("third", "--blocked-by", `${first}`);
		ok(["issue", "edit", String(third), "--add-blocked-by", `#${second}`]);
		ok(["issue", "close", String(first)]);
		assert.deepEqual(view(third, "blockedBy").blockedBy, {
			nodes: [
				{ number: first, title: "first", state: "CLOSED", url: `${gitea.url}/tester/work/issues/${first}` },
				{ number: second, title: "second", state: "OPEN", url: `${gitea.url}/tester/work/issues/${second}` },
			].map((i, n) => ({ id: view(third, "blockedBy").blockedBy.nodes[n].id, ...i })),
			totalCount: 2,
		});
		ok(["issue", "edit", String(third), "--remove-blocked-by", `${first},${second}`]);
		assert.deepEqual(blockers(third), []);
		assert.match(fails(["issue", "edit", String(third), "--remove-blocked-by", String(first)]), /does not exist/);
	});

	test("a sub-issue in another repository is refused, and nothing is linked", () => {
		const spec = create("holder");
		const there = ok(["issue", "create", "-R", "tester/other", "--title", "elsewhere ticket", "--body", "b"]);
		assert.match(fails(["issue", "edit", String(spec), "--add-sub-issue", there]), /sub-issue in another repository is not covered/);
		assert.deepEqual([tickets(spec), blockers(spec)], [[], []]);
	});

	test("a blocker in another repository is named by its URL", () => {
		const elsewhere = ok(["issue", "create", "-R", "tester/other", "--title", "elsewhere", "--body", "b"]);
		const n = create("waits", "--blocked-by", elsewhere);
		assert.deepEqual(view(n, "blockedBy").blockedBy.nodes.map((i: any) => i.url), [elsewhere]);
		assert.match(fails(["issue", "edit", String(n), "--add-blocked-by", "https://github.com/tester/other/issues/1"]), /not an issue of this Gitea/);
		assert.match(fails(["issue", "edit", String(n), "--add-blocked-by", "soon"]), /not an issue number or URL: soon/);
	});

	test("a blocker or spec that does not exist fails before anything is made or changed", () => {
		const n = create("alone");
		const count = () => JSON.parse(ok(["issue", "list", "--state", "all", "--limit", "500", "--json", "number"])).length;
		const before = count();
		assert.match(fails(["issue", "create", "-t", "t", "-b", "b", "--blocked-by", "999"]), /HTTP 404/);
		assert.match(fails(["issue", "create", "-t", "t", "-b", "b", "--parent", "999"]), /HTTP 404/);
		assert.equal(count(), before);
		assert.match(fails(["issue", "edit", String(n), "--title", "renamed", "--add-blocked-by", "999"]), /HTTP 404/);
		assert.equal(view(n, "title").title, "alone");
	});

	test("given a spec with two tickets, one blocking the other, when the spec is read, then both are its tickets and neither is its blocker", () => {
		const spec = create("spec");
		const external = create("external");
		ok(["issue", "edit", String(spec), "--add-blocked-by", String(external)]);
		const one = create("one", "--parent", String(spec));
		const two = create("two", "--blocked-by", String(one));
		ok(["issue", "edit", String(spec), "--add-sub-issue", String(two)]);

		assert.deepEqual(tickets(spec), [one, two]);
		assert.deepEqual(blockers(spec), [external]);
		assert.deepEqual(blockers(two), [one]);
		assert.equal(view(one, "body").body, `Part of #${spec}\n\nb`);
		assert.equal(view(two, "body").body, `Part of #${spec}\n\nb`);
		assert.deepEqual(view(one, "parent").parent, { id: view(one, "parent").parent.id, number: spec, title: "spec", state: "OPEN", url: `${gitea.url}/tester/work/issues/${spec}` });
		assert.equal(view(spec, "parent").parent, null);
		ok(["issue", "close", String(one)]);
		assert.deepEqual(view(spec, "subIssuesSummary").subIssuesSummary, { completed: 1, percentCompleted: 50, total: 2 });
		assert.deepEqual(view(external, "subIssuesSummary").subIssuesSummary, { completed: 0, percentCompleted: 0, total: 0 });
		const listed = JSON.parse(ok(["issue", "list", "--search", "spec in:title", "--json", "number,subIssues"]));
		assert.deepEqual(listed.map((i: any) => [i.number, i.subIssues.totalCount]), [[spec, 2]]);
	});

	test("a ticket stays one when its body is replaced, and is its spec's until it is removed", () => {
		const spec = create("spec");
		const other = create("other spec");
		const ticket = create("ticket", "--parent", String(spec));
		ok(["issue", "edit", String(ticket), "--body", "new text"]);
		assert.equal(view(ticket, "body").body, `Part of #${spec}\n\nnew text`);
		ok(["issue", "edit", String(ticket), "--body", `Part of #${spec}\n\nnewer`]);
		assert.equal(view(ticket, "body").body, `Part of #${spec}\n\nnewer`);
		assert.match(fails(["issue", "edit", String(other), "--add-sub-issue", String(ticket)]), new RegExp(`already a sub-issue of #${spec}`));
		assert.match(fails(["issue", "edit", String(spec), "--remove-blocked-by", String(ticket)]), /--remove-sub-issue/);
		ok(["issue", "edit", String(spec), "--remove-sub-issue", String(ticket)]);
		assert.deepEqual(tickets(spec), []);
		assert.equal(view(ticket, "body").body, "newer");
		assert.equal(view(ticket, "parent").parent, null);
		assert.match(fails(["issue", "edit", String(spec), "--remove-sub-issue", String(ticket)]), /not a sub-issue of/);
	});

	test("a ticket is the line and the dependency: one of them alone makes none, and --add-sub-issue completes it", () => {
		const spec = create("spec");
		const line = Number(ok(["issue", "create", "--title", "line only", "--body", `Part of #${spec}`]).split("/").pop());
		const dependency = create("dependency only");
		ok(["issue", "edit", String(spec), "--add-blocked-by", String(dependency)]);
		assert.deepEqual(tickets(spec), []);
		assert.deepEqual(blockers(spec), [dependency]);
		assert.equal(view(line, "parent").parent, null);
		ok(["issue", "edit", String(spec), "--add-sub-issue", `${line},${dependency}`]);
		assert.deepEqual(tickets(spec), [line, dependency]);
		assert.deepEqual(blockers(spec), []);
		assert.match(fails(["issue", "create", "-t", "t", "-b", `Part of #${spec}`, "--parent", String(dependency)]), new RegExp(`already says Part of #${spec}`));
		const gone = Number(ok(["issue", "create", "--title", "gone", "--body", "Part of #999"]).split("/").pop());
		assert.equal(view(gone, "parent").parent, null);
	});

	test("given an issue with a Priority, when another is set, then only the new one is left", () => {
		const n = create("ranked", "--label", "bug", "--label", "priority:low");
		ok(["issue", "edit", String(n), "--add-label", "Priority:High"]);
		assert.deepEqual(labels(n), ["bug", "priority:high"]);
		ok(["issue", "edit", String(n), "--add-label", "priority:high"]);
		assert.deepEqual(labels(n), ["bug", "priority:high"]);
		ok(["issue", "edit", String(n), "--remove-label", "priority:high"]);
		assert.deepEqual(labels(n), ["bug"]);
	});

	test("two Priorities at once are refused and nothing changes", () => {
		const n = create("one rank", "--label", "priority:medium");
		assert.match(fails(["issue", "edit", String(n), "--add-label", "priority:low,priority:urgent"]), /one Priority/);
		assert.match(fails(["issue", "create", "-t", "t", "-b", "b", "-l", "priority:low", "-l", "priority:high"]), /one Priority/);
		assert.deepEqual(labels(n), ["priority:medium"]);
	});

	test("the verify gate reads a spec and its tickets with their comments", async () => {
		const spec = create("Read by the gate");
		const ticket = Number(ok(["issue", "create", "-t", "its ticket", "-b", "TICKET-BODY", "--parent", String(spec)]).split("/").pop());
		const blocker = Number(ok(["issue", "create", "-t", "not its ticket", "-b", "BLOCKER-BODY"]).split("/").pop());
		ok(["issue", "edit", String(spec), "--add-blocked-by", String(blocker)]);
		ok(["issue", "comment", String(ticket), "--body", "TICKET-DECISION"]);
		const read = await publishedSpec(`spec/${spec}-read-by-the-gate`, async (args) => {
			const done = forge(args);
			return done.status === 0 ? done.stdout : undefined;
		});
		for (const s of ["Read by the gate", "TICKET-BODY", "TICKET-DECISION"]) assert.ok(read.includes(s), `${s}: ${read}`);
		assert.doesNotMatch(read, /BLOCKER-BODY/);
	});
	test("an issue that is created but cannot be linked is still named, and the failure with it", async () => {
		const dir = await gitea.repo("nodeps");
		await gitea.api("PATCH", "/repos/tester/nodeps", { has_issues: true, internal_tracker: { enable_issue_dependencies: false } });
		await gitea.api("POST", "/repos/tester/nodeps/issues", { title: "blocker" });
		const done = spawnSync("forge", ["issue", "create", "--title", "t", "--body", "", "--blocked-by", "1"], { cwd: dir, env: gitea.env, encoding: "utf8", timeout: 60_000 });
		assert.equal(done.status, 1, done.stderr);
		assert.equal(done.stdout, `${gitea.url}/tester/nodeps/issues/2\n`);
		assert.match(done.stderr, /#2 was created, but not linked: POST \/repos\/tester\/nodeps\/issues\/2\/dependencies: HTTP 404/);
	});

	test("a close Gitea refuses leaves no comment; a comment that fails after the close says the issue is closed", () => {
		const blocker = create("still open");
		const n = create("held", "--blocked-by", String(blocker));
		const said = () => view(n, "comments").comments.map((c: any) => c.body);
		assert.match(fails(["issue", "close", String(n), "--comment", "Done."]), /HTTP 412/);
		assert.deepEqual(said(), []);
		ok(["issue", "close", String(blocker)]);

		// A `tea` that cannot post a comment.
		const bin = tmpDir("mute-tea-");
		const real = spawnSync("sh", ["-c", "command -v tea"], { env: gitea.env, encoding: "utf8", timeout: 60_000 }).stdout.trim();
		fs.writeFileSync(path.join(bin, "tea"), `#!/bin/sh\ncase "$*" in *POST*/comments) echo "comment broke" >&2; exit 1 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
		const env = { ...gitea.env, PATH: gitea.env.PATH.replace(path.delimiter, `${path.delimiter}${bin}${path.delimiter}`) };
		const done = spawnSync("forge", ["issue", "close", String(n), "--comment", "Done."], { cwd: work, env, encoding: "utf8", timeout: 60_000 });
		assert.equal(done.status, 1, done.stderr);
		assert.match(done.stderr, new RegExp(`#${n} is closed, but the comment was not posted: .*comment broke`));
		assert.equal(view(n, "state").state, "CLOSED");

		ok(["issue", "reopen", String(n), "--comment", "Again."]);
		assert.deepEqual(said(), ["Again."]);
	});

});
