import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { locked } from "../scripts/lock.ts";
import { tmpDir } from "./sandbox.ts";

test("a lock file that cannot be written is locked through a read-only handle", { skip: process.getuid!() === 0 }, () => {
	const file = join(tmpDir("lock-"), "lock");
	writeFileSync(file, "");
	chmodSync(file, 0o400);
	const other = locked(file, () => spawnSync("flock", ["-n", file, "true"]).status);
	assert.equal(other, 1, "another process got the lock");
});

test("any other error from opening the lock file is thrown", () => {
	assert.throws(() => locked(tmpDir("lock-"), () => {}), { code: "EISDIR" });
});
