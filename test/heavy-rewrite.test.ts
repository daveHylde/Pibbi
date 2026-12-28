// The rewrite that puts `heavy` in front of tests and builds (#781): a shell command in, the command to run out.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import { programs, rewrite } from "../scripts/heavy-rewrite.ts";

const SLOTS = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));
const cli = (...args: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", SLOTS, "rewrite", ...args], { encoding: "utf8", timeout: 30_000 });

/** `^` marks where `heavy ` is put. */
const PREFIXED = [
	// plain, compound, pipes, lists, background, subshells, groups
	"^npm test",
	"cd x && ^npm test",
	"npm run typecheck && ^npm run check:diff && ^npm run smoke",
	"^go test ./... 2>&1 | tail -20",
	"false || ^dotnet build; echo done",
	"^bun test a.test.ts > /tmp/log 2>&1 &",
	"(cd tmp-clean && ^go test ./...)",
	"{ ^npm test; echo $?; }",
	"! ^npm test",
	"if ^npm test; then echo ok; else ^npm run build; fi",
	"for i in 1 2 3; do ^node --test test/a.test.ts; done",
	"while true; do ^pytest -q || break; done",
	"echo start\n^npm test\necho end",
	"^npm test # then build",
	"npm \\\n  --version; ^cargo test",
	"cat input.txt | ^npm test",
	"[[ -d x && -f y ]] && ^npm test",
	"(( i > 2 )) || ^npm test",
	"f() { ^npm test; }; f",
	"echo \"a \\\" \\b $((1 + (2))) c$\" $ && ^npm test",
	"cat a\\ b && ^npm test",
	"diff <(sort a) b && tee >(grep x) < <(^npm test)",
	"^ng build",
	"^vite build",
	"git commit -m \"$(cat <<'EOF'\nit's done\nEOF\n)\" && ^npm test",
	"echo \"a $(echo \")\") b\" ${#x} $# a#b && ^npm test",
	"cat <<EOF > f\nit's (\nEOF\n^npm test",
	"^npm test |& tee log",
	"^npm test &>>log",
	">log ^npm test",
	"2>/dev/null ^go test ./...",
	"^npx nx affected -t test --exclude=dotnet-application-integrationtests",
	"PATH=\"$HOME/bin:${PATH}\" ^npm test",
	"ls -d PATH=/x && ^npm test",
	// after env assignments and wrappers, before timeout
	"FOO=1 ^npm test",
	"A=\"x y\" B=$(date) ^npm test",
	"PATH=/opt/x:$PATH ^npm test",
	"^timeout 600 dotnet test",
	"cd a && CI=1 ^timeout -k 5 600 npm run build",
	"^env FOO=1 npm test",
	"nohup ^timeout 900 go test ./... &",
	"time ^npm test",
	"exec ^npm test",
	"^nice -n 10 npm test",
	// RTK's forms (rtk 0.45.0's `rtk rewrite`)
	"^rtk npm test",
	"^rtk npm run build",
	"export RTK_DB_PATH='/tmp/rtk/history.db'; ^rtk npm test",
	"FOO=1 ^rtk npm run build",
	"^rtk go test ./...",
	"^rtk vitest",
	"^rtk jest",
	"^rtk playwright test",
	"^rtk pytest -q",
	"^rtk dotnet build",
	"^rtk cargo test",
	"^rtk docker build .",
	// runners, from the recorded jobs
	"^node --experimental-strip-types --test --test-concurrency=4 test/verify-gate.test.ts",
	"^timeout 900 node --experimental-strip-types smoke.ts",
	"^node --experimental-strip-types scripts/targeted-check.ts a.ts",
	"^node --experimental-strip-types scripts/own-tmp.ts node --test",
	"^go -C tmp-clean test ./...",
	"^go build -o /tmp/x .",
	"^bun nx affected -t lint,test --base=abc --exclude=tag:skip-ci,dotnet-application-integrationtests",
	"^bun nx test address-register",
	"^bun nx run ui:test-unit -c coverage",
	"^bun nx build ui",
	"^nx run-many -t test -p companies-api,jobbi-api",
	"^bun run test",
	"^bun run build",
	"^bun run check:fix libs/a.ts",
	"^python3 -m unittest discover",
	"^python3 -I -m pytest",
	"^python3 .github/scripts/test_flux_cluster.py",
	"^pnpm test",
	"^pnpm run build",
	"^yarn test",
	"^npx vitest run",
	"^npx playwright test",
	"^bunx vitest",
	"^docker build .",
	"^docker compose build web",
	"^tofu test",
	"tofu init && ^tofu test",
	"^mise x opentofu@1.13.11 -- tofu test",
	"^bash scripts/keycloak-secrets-cutover.test.sh",
	"cd scripts && ^timeout 1800 ./import-2991.test.sh",
	"^tests/heavy/line",
	"^dotnet build libs/dotnet/application-integrationtests",
	"^timeout 600 tests/heavy/run",
	// nx test and check:fix where every project and file is named
	"^bun run check:fix libs/dotnet/application-unittests/Jobs/ATests.cs",
	"^bun run check:fix libs/a.ts 'apps/ui/src/app/[id]/page.tsx' 2>&1 | tail -20",
	"^bun nx test -c production address-register --skip-nx-cache",
	"^bun nx test address-register -- --filter \"$name\"",
	"^bun nx affected -t lint,test --base=\"$base\" --parallel 3 --exclude dotnet-application-integrationtests",
	"^bun nx affected -t lint,build",
	"^bun nx test address-register --filter 'FullyQualifiedName~Search'",
	// after flock's lock
	"flock /tmp/l ^npm test",
	"flock -w 600 /tmp/l ^timeout 600 dotnet build",
	"timeout 900 flock -x \"$HOME/lock\" ^go test ./...",
	"CI=1 flock /tmp/l ^env A=1 npm test",
	// npm's -w names a workspace, jest's sets the workers
	"^npm test -w ui",
	"^npx jest -w 4",
	"cat <<'EOF'\nfoo \\\nEOF\n^npm test",
	"function f { ^npm test; }; f",
];

const UNCHANGED = [
	// quoted strings, heredocs, comments, arguments
	'grep "npm test" README.md',
	'git commit -m "fix dotnet test"',
	"echo npm test",
	"echo 'a && npm test'",
	"echo \"a; npm test\"",
	"echo $'x\\'; npm test'",
	"git commit -m \"$(cat <<'EOF'\nrun npm test && npm run build\nEOF\n)\"",
	"cat <<EOF > f\nnpm test\nEOF",
	"cat <<-'A' <<B\n\tnpm test\n\tA\ngo test\nB",
	"cat <<< 'npm test'",
	"ls # && npm test",
	"bash -c 'npm test'",
	"ssh host 'npm test'",
	"echo `npm test`",
	"x=$(npm test 2>&1); echo \"$x\"",
	"out=$(cd a; go build ./... 2>&1)",
	"xargs npm test",
	"find . -exec go test {} +",
	"sudo npm test",
	"a=(npm test)",
	"man go test",
	"git log --grep build",
	// not heavy
	"npm run typecheck",
	"npm run lint",
	"bun run format:cs",
	"npx tsc --noEmit",
	"rtk tsc --noEmit",
	"go vet ./...",
	"dotnet format",
	"cargo clippy",
	"tofu validate",
	"npm ci",
	"npm install",
	"docker run --rm x",
	"docker ps",
	"bun nx affected -t lint --exclude=x",
	"node scripts/setup-report.ts",
	"node -e 'console.log(1)' --test",
	"node server.js --test",
	"npm test -- --watch",
	"npm run test:watch",
	"npm test --help",
	"command -v vitest",
	"bash -n scripts/a.test.sh",
	// already has heavy
	"heavy npm test",
	"heavy timeout 600 dotnet test",
	"cd x && FOO=1 heavy --size M go test ./...",
	"timeout 600 heavy npm test",
	"env HEAVY_FRONT=1 heavy npm test",
	"/home/me/.local/bin/heavy npm test",
	"heavy bash -c 'npm test && npm run build'",
	// Jobbi's scripts that take the slot themselves or refuse a held one
	"bun run check:fast",
	"bun run check:fix libs/dotnet/application-integrationtests/A.cs",
	"rtk dotnet test libs/dotnet/application-integrationtests",
	"timeout 3000 bun run check:fast --verbose",
	"bash scripts/check-fast.sh",
	"scripts/integration-tests-lock.sh dotnet test",
	"../../../scripts/integration-tests-lock.sh ./bin/Application.IntegrationTests -class X",
	"bun nx test dotnet-application-integrationtests",
	"bun nx run dotnet-application-integrationtests:test",
	"bun nx affected -t lint,test --base=origin/main",
	"bun nx run-many -t test",
	"bun nx run-many -t test -p dotnet-application-integrationtests",
	"dotnet test libs/dotnet/application-integrationtests",
	"scripts/flake-repro.sh ./bin/X.IntegrationTests 5",
	"scripts/integration-replay-collection.sh x",
	// Jobbi's integration tests may be among these
	"bun run check:fix $(git diff --name-only)",
	"bun run check:fix $files",
	"bun run check:fix libs/*.cs",
	// check:fix looks a source file's tests up in every test project, the integration tests too
	"bun run check:fix apps/apis/admin-api/Jobs/BronnoysundJob.cs",
	"bun run check:fix libs/a.ts A.cs",
	"bun run check:fix libs/dotnet/XunitRunnerConfigTests.cs",
	"bun run check:fix libs/dotnet/application-unittests/Helper.cs",
	// nx takes the words after -t as targets too
	"bun nx affected -t build test",
	"bun nx run-many -t build test -p a dotnet-application-integrationtests",
	"bun run check:fix libs/dotnet",
	"bun run check:fix",
	"bun nx test dotnet-application-integrationtests --filter A",
	"bun nx test $p",
	"bun nx test",
	"bun nx run \"$p:test\"",
	"bun nx run-many -t test -p \"$projects\"",
	"bun nx run-many -t test -p tag:lib",
	"bun nx run-many -t test -p companies-api jobbi-api",
	"bun nx run-many -t test -p tag:integrationtest",
	"bun nx run-many -t test -p 'dotnet-*'",
	"bun nx run-many -t test $args -p jobbi-api",
	"bun nx test -c production dotnet-application-integrationtests",
	"bun nx test --unknown value dotnet-application-integrationtests",
	"bun nx test address-register $FLAGS",
	"bun nx affected -t test --exclude='*,!dotnet-application-integrationtests'",
	"bun nx affected -t test --exclude=tag:integrationtest",
	"bun nx affected -t test --exclude=dotnet-application-integrationtests \"$@\"",
	"cd libs/dotnet/application-integrationtests && bun nx test jobbi-api",
	"cd libs/dotnet/application-integrationtests && bun run check:fix A.cs",
	"pushd libs/dotnet/application-integrationtests; dotnet test",
	// rare runners
	"next build",
	"turbo run build",
	"rtk next",
	"terraform test",
	"cargo llvm-cov",
	"docker buildx bake",
	// keeps running
	"npm run test:server & npm run e2e:start",
	"ng build -w",
	"npx vite build -w",
	"vitest -w",
	// a function or a heredoc that would be read wrong
	"function npm { echo from-function; }; npm test",
	"function npm() { echo; }; npm test",
	"cat <<EOF\nfoo \\\nEOF\nnpm test\nEOF",
	"flock /tmp/l -c 'npm test'",
	"flock 9",
	"flock /tmp/l bun run check:fast",
	// cannot be parsed with certainty
	"npm test 'unterminated",
	"npm test \\",
	"npm test \"$(echo\"",
	"cat <<EOF\nnpm test",
	"(npm test",
	"npm test )",
	"case $x in a) npm test;; esac",
	"npm() { echo; }; npm test",
	"PATH=/tmp/shims npm test",
	"export PATH=/usr/bin; npm test",
	"$RUNNER test",
	"coproc npm test",
];

const marked = (spec: string) => [spec.replaceAll("^", ""), spec.replaceAll("^", "heavy ")] as const;

test("heavy is put directly before the test or build itself", async (t) => {
	for (const spec of PREFIXED) {
		const [command, expected] = marked(spec);
		await t.test(command, () => assert.equal(rewrite(command), expected));
	}
});

test("everything else is unchanged", async (t) => {
	for (const command of UNCHANGED) await t.test(command, () => assert.equal(rewrite(command), command));
});

test("a rewritten command is not rewritten again", () => {
	for (const spec of PREFIXED) {
		const [, expected] = marked(spec);
		assert.equal(rewrite(expected), expected);
	}
});

test("slots.ts rewrite prints the command to run, byte for byte", () => {
	const changed = cli("--", "cd x && npm test\n");
	assert.deepEqual([changed.status, changed.stdout], [0, "cd x && heavy npm test\n"]);
	const same = cli("--", "echo npm test");
	assert.deepEqual([same.status, same.stdout], [0, "echo npm test"]);
});

test("slots.ts rewrite without one command fails and prints nothing", () => {
	for (const args of [[], ["npm test"], ["--"], ["--", "a", "b"]]) {
		const r = cli(...args);
		assert.deepEqual([r.status, r.stdout], [2, ""], args.join(" "));
	}
});

test("a long command is rewritten in good time", { timeout: 10_000 }, () => {
	assert.equal(rewrite("npm test;".repeat(100_000)), "heavy npm test;".repeat(100_000));
});

test("programs names what a command runs, and nothing that can be an argument", (t) => {
	const dir = tmpDir("heavy-programs");
	// Its own programs, so the names do not hang on what this machine has installed.
	const bin = tmpDir("heavy-programs-bin");
	for (const file of ["bash", "bun", "curl", "env", "git", "go", "node", "npm", "npx", "python3"]) writeFileSync(join(bin, file), "", { mode: 0o755 });
	const path = process.env.PATH;
	t.after(() => { process.env.PATH = path; });
	process.env.PATH = bin;
	for (const file of ["load-gen", "sim.ts", "run.sh", "deploy"]) writeFileSync(join(dir, file), "");
	const cases: [string, string[]][] = [
		["cd x && TOKEN=s3cret ./load-gen --key s3cret | tee log", ["load-gen"]],
		["node sim.ts s3cret; bash run.sh s3cret; bash deploy -m s3cret", ["node sim.ts", "bash run.sh", "bash deploy"]],
		["node dist/cli -m s3cret; node app --key s3cret.js", ["node"]],
		["node --experimental-strip-types sim.ts; bash s3cret; node; python3 -c 's3cret()'", ["node", "bash", "python3"]],
		["go vet ./... ; git -c a.b=s3cret push; git s3cret; npx s3cret", ["go vet", "git", "npx"]],
		["npm run s3cret && npm run build && bun nx lint ui", ["npm run", "npm run build", "bun nx lint"]],
		["env --chdir s3cret ./load-gen; TOKEN= s3cret ./load-gen; ./s3cret", ["other"]],
		["curl s3cret; $S3CRET run", ["curl"]],
		["cat <<EOF\ns3cret\nEOF", []],
		["cat <<EOF\nfoo \\\nEOF\ns3cret\nEOF", ["?"]],
		["heavy npm test", []],
		["echo 's3cret", ["?"]],
	];
	for (const [command, expected] of cases) assert.deepEqual(programs(command, dir), expected, command);
});
