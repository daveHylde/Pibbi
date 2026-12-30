import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { noDocker, startGitea } from "./gitea.ts";
import { fakeIssue, git, ticketRepo } from "./ticket-repo.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/ticket-state.ts", import.meta.url));

/** `ticket-state.ts check 7` in `cwd`, where issue 7 of o/r has `body`. */
function check(body: string | null, cwd = ticketRepo(), args = ["check", "7", "-R", "o/r"]) {
	const done = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { cwd, env: fakeIssue(7, body), encoding: "utf8", timeout: 60_000 });
	return { code: done.status, said: done.stderr.trim() };
}

test("a ticket with no State section, or an empty one, is refused", () => {
	for (const body of [null, "", "What to do.", "## State\n", "Text\n\n## State\n\n<!-- branch, done, next -->\n\n## Notes\n\nx", "```md\n## State\n\nan example\n```", "### State\n\nx"]) {
		const { code, said } = check(body);
		assert.equal(code, 1, String(body));
		assert.match(said, /#7 has no .*## State/);
	}
});

test("a State section that names no branch passes", () => {
	for (const body of ["## State\n\n- **Next:** measure it.", "Text\r\n\r\n## State\r\n\r\n- **Next:** measure it.\r\n", "## State\n\nDone.\n\n## Notes\n\n- **Branch:** `old/one`"])
		assert.deepEqual(check(body), { code: 0, said: "" }, body);
});

test("a State section that names a branch passes only when the remote has all of it", () => {
	const cwd = ticketRepo();
	const body = "## State\n\n- **Branch:** `feat/x` (pushed)\n- **Next:** build it.\n";
	assert.match(check(body, cwd).said, /`feat\/x`.*not on the remote/);

	git(cwd, "checkout", "-q", "-b", "feat/x");
	git(cwd, "commit", "-q", "--allow-empty", "-m", "one");
	assert.match(check(body, cwd).said, /not on the remote/, "only here");
	git(cwd, "push", "-q", "origin", "feat/x");
	assert.deepEqual(check(body, cwd), { code: 0, said: "" });

	git(cwd, "commit", "-q", "--allow-empty", "-m", "two");
	const ahead = check(body, cwd);
	assert.equal(ahead.code, 1);
	assert.match(ahead.said, /`feat\/x`.*1 commit.*not pushed/);
});

test("commits only the remote has are no reason to refuse, nor is having no local copy", () => {
	const cwd = ticketRepo();
	const body = "## State\n\n- **Branch:** `feat/x`\n";
	const other = path.join(cwd, "../other");
	git(cwd, "clone", "-q", git(cwd, "remote", "get-url", "origin"), other);
	git(other, "commit", "-q", "--allow-empty", "-m", "elsewhere");
	git(other, "push", "-q", "origin", "HEAD:feat/x");
	assert.deepEqual(check(body, cwd), { code: 0, said: "" });
	git(cwd, "branch", "feat/x");
	assert.deepEqual(check(body, cwd), { code: 0, said: "" });
});

test("what cannot be read is a refusal that says so", () => {
	const cwd = ticketRepo();
	const missing = check("x", cwd, ["check", "8", "-R", "o/r"]);
	assert.equal(missing.code, 1);
	assert.match(missing.said, /#8 could not be read/);
	fs.rmSync(git(cwd, "remote", "get-url", "origin"), { recursive: true });
	const gone = check("## State\n\n- **Branch:** `main`\n", cwd);
	assert.equal(gone.code, 1);
	assert.match(gone.said, /origin could not be read/);
	for (const args of [["check"], ["check", "7", "--wat"]]) assert.match(check("x", cwd, args).said, /usage: ticket-state/);
});

test("on Gitea the check reads the issue and the branch there", { skip: noDocker }, async () => {
	const gitea = await startGitea();
	try {
		const cwd = await gitea.repo("app");
		const { number } = await gitea.api<{ number: number }>("POST", "/repos/tester/app/issues", { title: "T", body: "## State\n\n- **Branch:** `feat/x`\n" });
		const run = () => spawnSync(SCRIPT, ["check", String(number), "-R", "tester/app"], { cwd, env: gitea.env, encoding: "utf8", timeout: 60_000 });
		assert.match(run().stderr, /`feat\/x`.*not on the remote/);
		await gitea.api("POST", "/repos/tester/app/branches", { new_branch_name: "feat/x", old_branch_name: "main" });
		const pushed = run();
		assert.deepEqual([pushed.status, pushed.stderr], [0, ""]);
	} finally {
		await gitea.stop();
	}
});
