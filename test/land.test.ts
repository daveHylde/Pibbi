import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "./expect.ts";

// shippediduda's land.sh in real git repos. The forge, the CI watch and the merge check are fakes: the last two have
// their own tests, and land.sh finds all three by path, so it runs from a copy of its place in the tree.
const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi");

const FORGE = `#!/bin/bash
echo "$*" >>"$T/forge.log"
if [ -s "$T/fail" ] && [[ $* =~ $(cat "$T/fail") ]]; then echo "HTTP 502" >&2; exit 1; fi
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr threads") cat "$T/threads.json" ;;
  "pr squash-message") [ -e "$T/no-message" ] || printf 'feat: a thing\\n\\nWhy.\\n' ;;
  "pr view")
    head=$(git -C "$T/origin.git" rev-parse topic)
    jq --arg head "$head" '.headRefOid = $head' "$T/view.json" ;;
  "pr merge")
    cat >"$T/body"
    if [ -s "$T/refuse" ]; then
      sed -i 1d "$T/refuse"
      cat "$T/refusal" >&2
      exit 1
    fi
    [ ! -e "$T/hides" ] || exit 0
    jq '.state = "MERGED" | .mergeCommit = {oid: "abc123"}' "$T/view.json" >"$T/new" && mv "$T/new" "$T/view.json"
    [ ! -e "$T/lies" ] || { echo "HTTP 502" >&2; exit 1; } ;;
  *) echo "fake forge: $*" >&2; exit 1 ;;
esac
`;
// Green unless $T/red; $T/on-ci runs meanwhile.
const CI_WATCH = `#!/bin/bash
echo ci >>"$T/ci.log"
[ ! -e "$T/on-ci" ] || bash "$T/on-ci"
[ ! -e "$T/no-watch" ] || exit 0
git -C "$T/origin.git" rev-parse topic >"$CI_WATCH_DIR/ci-$1.head"
if [ -e "$T/red" ]; then cat "$T/red" >"$CI_WATCH_DIR/ci-$1.err"; cat "$T/red.exit" >"$CI_WATCH_DIR/ci-$1.exit"
else : >"$CI_WATCH_DIR/ci-$1.err"; echo 0 >"$CI_WATCH_DIR/ci-$1.exit"; fi
`;
const MERGE_CHECK = `#!/bin/bash
echo "$*" >>"$T/check.log"
[ ! -e "$T/on-check" ] || bash "$T/on-check"
[ ! -e "$T/check" ] || echo "check's reason" >&2
[ ! -e "$T/check" ] || { cat "$T/check"; exit "$(cat "$T/check.exit")"; }
echo "merge #12 $(git -C "$T/origin.git" rev-parse topic)"
`;

function fixture(t: TestContext, files: Record<string, string> = { "docs/a.md": "a\n" }) {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "land-"));
	t.after(() => fs.rmSync(T, { recursive: true, force: true }));
	const at = (name: string) => path.join(T, name);
	const put = (name: string, text: string, mode = 0o644) => {
		fs.mkdirSync(path.dirname(at(name)), { recursive: true });
		fs.writeFileSync(at(name), text, { mode });
	};
	const env = {
		...process.env, T, PATH: `${at("bin")}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
	};
	const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", at(dir), ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	const commit = (dir: string, changes: Record<string, string>) => {
		for (const [name, text] of Object.entries(changes)) put(`${dir}/${name}`, text);
		git(dir, "add", "-A");
		git(dir, "commit", "-qm", "change");
	};

	const skill = "skills/pibbi/shippediduda";
	put(`${skill}/land.sh`, fs.readFileSync(path.join(SKILLS, "shippediduda/land.sh"), "utf8"), 0o755);
	put("skills/pibbi/merge-train/pr-lib.sh", fs.readFileSync(path.join(SKILLS, "merge-train/pr-lib.sh"), "utf8"));
	put(`${skill}/ci-watch.sh`, CI_WATCH, 0o755);
	put(`${skill}/merge-check.sh`, MERGE_CHECK, 0o755);
	put("scripts/bin/forge", FORGE, 0o755);
	put("bin/sleep", "#!/bin/bash\n", 0o755);
	put("threads.json", "[]");
	put("refusal", "the head branch is not up to date with the base branch\n");

	const view: Record<string, unknown> = {
		state: "OPEN", isDraft: false, isCrossRepository: false, labels: [], headRefName: "topic", baseRefName: "main",
		mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", mergeCommit: null, reviews: [], comments: [],
	};
	const pr = (change: Record<string, unknown>) => put("view.json", JSON.stringify(Object.assign(view, change)));
	pr({});

	execFileSync("git", ["init", "-q", "--bare", "-b", "main", at("origin.git")]);
	execFileSync("git", ["clone", "-q", at("origin.git"), at("work")], { env, stdio: "ignore" });
	git("work", "checkout", "-qB", "main");
	commit("work", { "shared.txt": "one\n" });
	git("work", "push", "-q", "origin", "main");
	execFileSync("git", ["clone", "-q", at("origin.git"), at("other")], { env, stdio: "ignore" });
	git("work", "checkout", "-qb", "topic");
	commit("work", files);
	git("work", "push", "-q", "origin", "topic");

	return {
		T, put, pr,
		head: () => git("origin.git", "rev-parse", "topic"),
		mainMoves: (changes: Record<string, string>) => {
			commit("other", changes);
			git("other", "push", "-q", "origin", "main");
			pr({ mergeStateStatus: "BEHIND" });
		},
		local: () => git("work", "rev-parse", "HEAD"),
		contains: (name: string) => git("origin.git", "ls-tree", "-r", "--name-only", "topic").split("\n").includes(name),
		lines: (name: string) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), "utf8").split("\n").filter(Boolean) : []),
		merges() {
			return this.lines("forge.log").filter((l) => l.startsWith("pr merge"));
		},
		land: (...args: string[]) => {
			const r = spawnSync("bash", [at(`${skill}/land.sh`), ...args, "12"], { cwd: at("work"), env, encoding: "utf8" });
			return { code: r.status, out: r.stdout, err: r.stderr };
		},
	};
}

const review = (login: string, body: string, submittedAt = "2026-12-29T20:00:00Z") => ({ author: { login }, state: "COMMENTED", body, submittedAt });

test("given a green PR level with main, when it lands, then exactly that head is squash-merged with its own message", (t) => {
	const f = fixture(t);
	const head = f.head();
	const r = f.land();
	expect(r.out).toBe("merged #12 abc123\n");
	expect(r.code).toBe(0);
	expect(f.merges()).toEqual([`pr merge 12 --squash --match-head-commit ${head} --subject feat: a thing --body-file -`]);
	expect(f.lines("body")).toEqual(["Why."]);
});

test("given main moved in other files, when it lands, then it merges as it is, without another CI round", (t) => {
	const f = fixture(t);
	f.mainMoves({ "b.txt": "b\n" });
	const head = f.head();
	expect(f.land().code).toBe(0);
	expect(f.head()).toBe(head);
	expect(f.lines("ci.log").length).toBe(1);
});

for (const status of ["BEHIND", "CLEAN"]) test(`given main changed a file of a PR the forge calls ${status}, when it lands, then it is held and neither branch nor PR is touched`, (t) => {
	const f = fixture(t, { "shared.txt": "one\ntwo\n" });
	f.mainMoves({ "shared.txt": "zero\none\n" });
	f.pr({ mergeStateStatus: status });
	const head = f.head();
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("main changed files of this PR");
	expect(r.out).toContain("shared.txt");
	expect(f.head()).toBe(head);
	expect(f.merges()).toEqual([]);
});

for (const name of ["db/Migrations/002_add.cs", "db/002.sql"]) {
	for (const status of ["BEHIND", "CLEAN"]) {
		test(`given ${name} on a PR behind main that the forge calls ${status}, when it lands, then it is brought level and CI runs again first`, (t) => {
			const f = fixture(t, { [name]: "x\n" });
			f.mainMoves({ "b.txt": "b\n" });
			f.pr({ mergeStateStatus: status });
			const r = f.land();
			expect(r.code).toBe(0);
			expect(f.contains("b.txt")).toBe(true);
			expect(f.lines("ci.log").length).toBe(2);
			expect(f.merges()[0]).toContain(f.head());
		});
	}
}

test("given a forge that refuses a PR behind main, when it lands, then it is brought level and merged", (t) => {
	const f = fixture(t);
	f.mainMoves({ "b.txt": "b\n" });
	f.put("refuse", "once\n");
	expect(f.land().code).toBe(0);
	expect(f.contains("b.txt")).toBe(true);
	expect(f.lines("ci.log").length).toBe(2);
	expect(f.local()).toBe(f.head());
});

test("given a merge of a PR behind main that fails on the network, when it lands, then it tries again without touching the branch", (t) => {
	const f = fixture(t);
	f.mainMoves({ "b.txt": "b\n" });
	f.put("refuse", "once\n");
	f.put("refusal", "HTTP 502\n");
	const head = f.head();
	expect(f.land().code).toBe(0);
	expect(f.head()).toBe(head);
	expect(f.merges().length).toBe(2);
});

test("given a push of the level branch that fails, when it lands again, then it picks up where it was", (t) => {
	const f = fixture(t, { "db/002.sql": "x\n" });
	f.mainMoves({ "b.txt": "b\n" });
	const head = f.head();
	f.put("origin.git/hooks/pre-receive", "#!/bin/bash\nexit 1\n", 0o755);
	const r = f.land();
	expect(r.code).toBe(2);
	expect(r.err).toContain("cannot push the merge of main");
	expect(f.local()).toBe(head);

	fs.rmSync(path.join(f.T, "origin.git/hooks/pre-receive"));
	expect(f.land().code).toBe(0);
	expect(f.contains("b.txt")).toBe(true);
});

test("given edits in the checkout that the level branch would overwrite, when it lands, then it says how to follow", (t) => {
	const f = fixture(t, { "db/002.sql": "x\n" });
	f.mainMoves({ "b.txt": "b\n" });
	f.put("work/b.txt", "mine\n");
	const r = f.land();
	expect(r.code).toBe(2);
	expect(r.err).toContain(`git merge --ff-only ${f.head()}`);
	expect(fs.readFileSync(path.join(f.T, "work/b.txt"), "utf8")).toBe("mine\n");
});

test("given a fork's PR with migrations behind main, when it lands, then it is held and nothing is pushed", (t) => {
	const f = fixture(t, { "db/002.sql": "x\n" });
	f.mainMoves({ "b.txt": "b\n" });
	f.pr({ isCrossRepository: true });
	const head = f.head();
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("in a fork");
	expect(f.head()).toBe(head);
});

test("given a conflict without a shared file, when it lands, then it is held", (t) => {
	const f = fixture(t, { thing: "a file\n" });
	f.mainMoves({ "thing/x.txt": "a directory\n" });
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("it conflicts with main");
	expect(f.merges()).toEqual([]);
});

test("given main moves during every CI round of a PR with migrations, when it lands, then it stops after three", (t) => {
	const f = fixture(t, { "db/002.sql": "x\n" });
	f.mainMoves({ "b.txt": "b\n" });
	f.put("on-ci", `cd "$T/other" && date +%N >>n.txt && git add -A && git commit -qm n && git push -q origin main`);
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("main moved during CI 3 times");
	expect(f.merges()).toEqual([]);
});

test("given a merge call that fails after merging, when it lands, then it reports the merge", (t) => {
	const f = fixture(t);
	f.put("lies", "");
	const r = f.land();
	expect(r.out).toBe("merged #12 abc123\n");
	expect(f.merges().length).toBe(1);
});

test("given a forge that keeps refusing, when it lands, then it gives up with the forge's error", (t) => {
	const f = fixture(t);
	f.put("refuse", "1\n2\n3\n4\n5\n6\n");
	const r = f.land();
	expect(r.code).toBe(2);
	expect(r.err).toContain("not up to date");
	expect(f.merges().length).toBe(4);
});

test("given feedback nobody has read, when it lands, then it is printed and only --read with its time lets it merge", (t) => {
	const f = fixture(t);
	f.pr({ reviews: [review("bot", "This breaks X"), review("bot", "")], comments: [{ author: { login: "ann" }, body: "And Y", createdAt: "2026-12-29T22:30:00+02:00" }] });
	const r = f.land();
	expect(r.code).toBe(5);
	expect(r.out).toContain("This breaks X");
	expect(r.out).toContain("ann (comment)");
	expect(f.merges()).toEqual([]);
	const read = /--read (\d+)/.exec(r.out)?.[1] ?? "";
	expect(Number(read)).toBe(Date.parse("2026-12-29T20:30:00Z") / 1000);

	expect(f.land("--read", String(Number(read) - 1)).code).toBe(5);
	expect(f.land("--read", read).code).toBe(0);
});

test("given a comment the caller posted, when it lands with --mine, then only the others are feedback", (t) => {
	const f = fixture(t);
	const url = "https://git.example/o/r/pulls/12#issuecomment-";
	const comment = (id: number, body: string) => ({ author: { login: "ann" }, body, createdAt: "2026-12-29T20:00:00Z", url: url + id });
	f.pr({ comments: [comment(1, "Needs human: risk"), comment(12, "Wait")] });
	const r = f.land("--mine", `${url}1`);
	expect(r.code).toBe(5);
	expect(r.out).toContain("Wait");
	expect(r.out).not.toContain("Needs human");
	expect(f.land("--mine", `${url}1`, "--mine", `${url}12`).code).toBe(0);
});

test("given a review not yet submitted, when it lands, then it is no feedback", (t) => {
	const f = fixture(t);
	f.pr({ reviews: [{ ...review("ann", "Draft"), submittedAt: null }] });
	expect(f.land().code).toBe(0);
});

test("given feedback and a hold, when it lands, then one run tells of both", (t) => {
	const f = fixture(t);
	f.pr({ reviews: [review("bot", "Nit")] });
	f.put("check", "held #12: needs-human on the PR\n");
	f.put("check.exit", "1");
	const r = f.land();
	expect(r.code).toBe(5);
	expect(r.out).toContain("also: held #12: needs-human on the PR");
});

test("given a review bot that never reviews, when it lands with --review, then it is held; its review lets it go on", (t) => {
	const f = fixture(t);
	const r = f.land("--review", "bot");
	expect(r.code).toBe(1);
	expect(r.out).toContain("no review by bot");
	f.pr({ reviews: [review("bot", "")] });
	expect(f.land("--review", "bot").code).toBe(0);
});

test("given an unresolved thread, when it lands, then it is held with the thread", (t) => {
	const f = fixture(t);
	f.put("threads.json", '[{"id":"77","path":"docs/a.md"}]');
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain('"77"');
	expect(f.merges()).toEqual([]);
});

const holds: [string, Record<string, unknown>, string][] = [
	["a draft", { isDraft: true }, "it is a draft"],
	["a closed PR", { state: "CLOSED" }, "it is closed"],
	["an on-hold label", { labels: [{ name: "On-Hold" }] }, "it is labelled on-hold"],
	["requested changes", { reviewDecision: "CHANGES_REQUESTED" }, "a review requests changes"],
	["a conflict", { mergeStateStatus: "DIRTY" }, "it conflicts with main"],
	["a branch rule", { mergeStateStatus: "BLOCKED" }, "a branch rule blocks it"],
	["a state the forge never works out", { mergeStateStatus: "UNKNOWN" }, "UNKNOWN"],
];
for (const [what, change, says] of holds) {
	test(`given ${what}, when it lands, then it is held`, (t) => {
		const f = fixture(t);
		f.pr(change);
		const r = f.land();
		expect(r.code).toBe(1);
		expect(r.out).toContain(says);
		expect(f.merges()).toEqual([]);
	});
}

test("given red CI, when it lands, then it is held with the failure", (t) => {
	const f = fixture(t);
	f.put("red", "unit: failed\n");
	f.put("red.exit", "1");
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("CI is red: unit: failed");
});

test("given a push by someone else, when it lands, then it is held", (t) => {
	const f = fixture(t);
	f.put("on-ci", `cd "$T/other" && git fetch -q && git checkout -q topic && echo x >x && git add -A && git commit -qm x && git push -q origin topic`);
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("someone pushed");
	expect(f.merges()).toEqual([]);
});

test("given a running merge train, when it lands, then the train keeps the merge", (t) => {
	const f = fixture(t);
	f.put("check", "train #12\n");
	f.put("check.exit", "3");
	const r = f.land();
	expect(r.code).toBe(3);
	expect(r.out).toContain("train #12\n");
	expect(f.merges()).toEqual([]);
});

test("given an approved change, when it lands, then the merge check gets it", (t) => {
	const f = fixture(t);
	expect(f.land("--approved", "0123456789ab").code).toBe(0);
	expect(f.lines("check.log")).toEqual(["--approved 0123456789ab 12"]);
});

test("given a merged PR, when it lands again, then it says so", (t) => {
	const f = fixture(t);
	f.pr({ state: "MERGED", mergeCommit: { oid: "abc123" } });
	expect(f.land()).toEqual({ code: 0, out: "merged #12 abc123\n", err: "" });
});

test("given bad arguments, when it runs, then it shows its usage", (t) => {
	expect(fixture(t).land("--read", "soon").code).toBe(2);
});

// Nothing is merged on an answer it did not get.
const broken: [string, Record<string, string>, string][] = [
	["a CI watch without a result", { "no-watch": "" }, "the CI watch gave no result"],
	["an unknown CI result", { red: "HTTP 502\n", "red.exit": "75" }, "no CI result (exit 75)"],
	["unreadable reviews", { fail: "^pr view 12 --json reviews$" }, "cannot read #12's reviews"],
	["unreadable reviews and comments", { fail: "reviews,comments" }, "cannot read #12's reviews and comments"],
	["unreadable threads", { fail: "^pr threads" }, "cannot read #12's review threads"],
	["an unreadable PR", { fail: "^pr view" }, "cannot read #12"],
	["a merge check that fails", { check: "", "check.exit": "2" }, "check's reason"],
	["a merge check that says something else", { check: "merged #12\n", "check.exit": "0" }, "the merge check says: merged #12"],
	["no squash message", { "no-message": "" }, "cannot read #12's commits"],
	["a merge the forge took but does not show", { hides: "" }, "does not show it as merged"],
];
for (const [what, files, says] of broken) {
	test(`given ${what}, when it lands, then it stops with an error`, (t) => {
		const f = fixture(t);
		f.pr({ reviews: [review("bot", "")] });
		for (const [name, text] of Object.entries(files)) f.put(name, text);
		const r = f.land("--review", "bot");
		expect(r.err).toContain(says);
		expect(r.code).toBe(2);
	});
}

test("given labels that cannot be read, when it lands, then it stops with an error", (t) => {
	const f = fixture(t);
	f.pr({ labels: null });
	const r = f.land();
	expect(r.code).toBe(2);
	expect(r.err).toContain("cannot read #12's labels");
});

test("given a main that cannot be fetched, when it lands, then it stops with git's error", (t) => {
	const f = fixture(t);
	f.pr({ baseRefName: "gone" });
	const r = f.land();
	expect(r.code).toBe(2);
	expect(r.err).toContain("cannot fetch gone");
});

test("given a push after CI, when it lands, then it is held", (t) => {
	const f = fixture(t);
	f.put("on-check", `cd "$T/other" && git fetch -q && git checkout -q topic && echo x >x && git add -A && git commit -qm x && git push -q origin topic`);
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("someone pushed");
	expect(f.merges()).toEqual([]);
});

test("given a merge check that holds, when it lands, then its reason is shown", (t) => {
	const f = fixture(t);
	f.put("check", "held #12: CI is not green on its head\n");
	f.put("check.exit", "1");
	const r = f.land();
	expect(r.code).toBe(1);
	expect(r.out).toContain("check's reason");
});
