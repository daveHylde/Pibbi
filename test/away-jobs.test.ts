/**
 * Which heavy jobs may run on the other machine (scripts/away-jobs.ts).
 *   node --experimental-strip-types --test test/away-jobs.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { listed, matches } from "../scripts/away-jobs.ts";

const PIBBI = "daveHylde/Pibbi";
const JOBBI = "WeAreWorkadvisor/Jobbi";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const EXCLUDE = "--exclude=dotnet-application-integrationtests";
const words = (command: string) => command.split(" ");

test("Pibbi's tests, Go tests, type check and check:diff may move, also inside a timeout", () => {
	for (const command of [
		"node --test test/*.test.ts",
		"node --experimental-strip-types --test --test-concurrency=4 test/room.test.ts test/slots.test.ts",
		"node --experimental-strip-types --test --test-name-pattern room test/room.test.ts",
		"node --experimental-strip-types --test --test-name-pattern=room test/room.test.ts",
		"node --experimental-strip-types scripts/own-tmp.ts node --experimental-strip-types --test test/room.test.ts",
		"go test ./...",
		"go test -count=1 -run TestX -race -v -timeout 5m -short ./internal/dash ./internal/...",
		"npm run typecheck",
		"bun run test",
		"npm run check:diff",
		"timeout 600 npm run test",
		"timeout -k 5 10m npm run test",
	]) {
		const found = listed(PIBBI, words(command));
		assert.ok(found, command);
		assert.equal(found.lockfile, "package-lock.json");
		assert.deepEqual(found.install, ["npm", "ci"]);
	}
});

test("anything else stays: unknown flags, outputs, shells and other repos", () => {
	for (const command of [
		"npm run test --fix",
		"npm run test -- -u",
		"npm run lint",
		"npm test",
		"npm ci",
		"node --test -u test/room.test.ts",
		"node --test --test-update-snapshots test/room.test.ts",
		"node --test --test-reporter-destination=out.txt test/room.test.ts",
		"node --test",
		"node --test other/room.test.ts",
		"node --test test/../scripts/x.test.ts",
		"node scripts/room.ts",
		"go test -coverprofile=/tmp/x ./...",
		"go test -coverprofile cover.out ./...",
		"go test -update ./...",
		"go test example.com/pkg",
		"go test ../other",
		"go test -run",
		"go build ./...",
		"timeout -s KILL 5 npm run test",
		"timeout npm run test",
		"bash -c npm",
		"heavy npm run test",
	])
		assert.equal(listed(PIBBI, words(command)), undefined, command);
	for (const argument of ["a;rm", "$(id)", "a|b", "`id`", "a&b", "x>y", "a\nb"])
		assert.equal(listed(PIBBI, ["node", "--test", "--test-name-pattern", argument, "test/room.test.ts"]), undefined, argument);
	assert.equal(listed("acme/one", words("npm run test")), undefined);
});

test("Jobbi's affected lint, unit tests and type check may move, with a full base commit", () => {
	for (const command of [
		`bun nx affected -t lint --base=${SHA}`,
		`bun nx affected -t lint,typecheck --base=${SHA} --output-style=static`,
		`bun nx affected -t lint test typecheck --base=${SHA} ${EXCLUDE}`,
		`bun nx affected -t test --base=${SHA} --exclude=web,dotnet-application-integrationtests -c coverage`,
		`timeout 900 bun nx affected -t test --base=${SHA} ${EXCLUDE} -c no-sandbox-coverage`,
	]) {
		const found = listed(JOBBI, words(command));
		assert.ok(found, command);
		assert.equal(found.lockfile, "bun.lock");
		assert.deepEqual(found.install, ["bun", "install", "--frozen-lockfile"]);
		assert.equal(found.base, SHA);
		assert.ok(found.results.some((glob) => matches("coverage/web/lcov.info", glob)), command);
	}
});

test("Jobbi's integration tests, fixes, other targets and a base that is no full commit stay", () => {
	for (const command of [
		`bun nx affected -t test --base=${SHA}`,
		`bun nx affected -t test --base=${SHA} --exclude=web`,
		`bun nx affected -t lint --base=${SHA} --fix`,
		`bun nx affected -t lint -u --base=${SHA}`,
		`bun nx affected -t e2e --base=${SHA}`,
		`bun nx affected -t lint build --base=${SHA}`,
		`bun nx affected -t lint`,
		`bun nx affected -t lint --base=main`,
		`bun nx affected -t lint --base=0123456`,
		`bun nx affected --base=${SHA}`,
		`bun nx affected -t lint --base=${SHA} -c production`,
		`bun nx affected -t lint --base=${SHA} --outputPath=dist`,
		"bun nx test dotnet-application-integrationtests",
		"bun nx run web:serve",
		"bun run migrate",
	])
		assert.equal(listed(JOBBI, words(command)), undefined, command);
});

test("a result glob matches one path segment per star and nothing above its folder", () => {
	const glob = "libs/dotnet/*/TestResults/*/coverage.cobertura.xml";
	assert.equal(matches("libs/dotnet/a/TestResults/b/coverage.cobertura.xml", glob), true);
	for (const path of ["libs/dotnet/a/x/TestResults/b/coverage.cobertura.xml", "libs/dotnet/../TestResults/b/coverage.cobertura.xml", "libs/dotnet/a/TestResults/b/coverage.cobertura.xml.sh", "libs/dotnet/a/TestResults/b/coverageXcobertura.xml"])
		assert.equal(matches(path, glob), false, path);
});
