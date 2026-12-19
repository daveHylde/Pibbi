import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "./expect.ts";

// nilsson-dash/build.sh, against a fake go that logs each build: it builds only when the binary is missing, older
// than the source or built from another copy. The Go code's own tests run below when go is installed.
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../nilsson-dash");

function sandbox() {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "nilsson-dash-"));
	fs.mkdirSync(path.join(T, "bin"));
	fs.writeFileSync(path.join(T, "bin/go"), `#!/bin/bash\necho "$*" >>"${T}/go-calls"\nprintf '#!/bin/sh\\n' >"$3"; chmod +x "$3"\n`, { mode: 0o755 });
	fs.cpSync(SRC, path.join(T, "src"), { recursive: true });
	const env = { ...process.env, XDG_CACHE_HOME: path.join(T, "cache"), PATH: `${path.join(T, "bin")}:${process.env.PATH}` };
	const build = (dir = path.join(T, "src")) => spawnSync("bash", [path.join(dir, "build.sh")], { env, encoding: "utf8" });
	const builds = () => (fs.existsSync(path.join(T, "go-calls")) ? fs.readFileSync(path.join(T, "go-calls"), "utf8").trim().split("\n").length : 0);
	const age = (file: string, seconds: number) => {
		const t = Date.now() / 1000 + seconds;
		fs.utimesSync(file, t, t);
	};
	return { T, build, builds, age };
}

test("build.sh builds only when the binary is missing, stale or from another copy", () => {
	const { T, build, builds, age } = sandbox();
	try {
		const bin = path.join(T, "cache/nilsson-dash/nilsson-dash");
		expect(build().stdout.trim()).toBe(bin);
		expect(builds()).toBe(1);
		age(path.join(T, "src/main.go"), -3600);
		expect(build().stdout.trim()).toBe(bin);
		expect(builds()).toBe(1);
		age(path.join(T, "src/main.go"), 3600);
		build();
		expect(builds()).toBe(2);
		fs.cpSync(path.join(T, "src"), path.join(T, "other"), { recursive: true });
		build(path.join(T, "other"));
		expect(builds()).toBe(3);
		expect(fs.readdirSync(path.join(T, "cache/nilsson-dash")).filter((f) => f.startsWith(".build"))).toEqual([]);
	} finally {
		fs.rmSync(T, { recursive: true, force: true });
	}
});

test("build.sh without go says so", () => {
	const { T } = sandbox();
	try {
		const nogo = path.join(T, "nogo");
		fs.mkdirSync(nogo);
		for (const c of ["dirname", "find", "mkdir", "mv", "cat"]) {
			const which = spawnSync("bash", ["-c", `command -v ${c}`], { encoding: "utf8" }).stdout.trim();
			fs.symlinkSync(which, path.join(nogo, c));
		}
		const bash = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();
		const r = spawnSync(bash, [path.join(T, "src/build.sh")], { env: { ...process.env, PATH: nogo, XDG_CACHE_HOME: path.join(T, "cache") }, encoding: "utf8" });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Go is not installed");
	} finally {
		fs.rmSync(T, { recursive: true, force: true });
	}
});

const haveGo = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;

test("nilsson-dash go vet and go test pass", { skip: !haveGo && "go not installed" }, () => {
	for (const args of [["vet", "./..."], ["test", "-count=1", "./..."]]) {
		const r = spawnSync("go", args, { cwd: SRC, encoding: "utf8", timeout: 300_000 });
		if (r.status !== 0) throw new Error(`go ${args.join(" ")} failed:\n${r.stdout}${r.stderr}`);
	}
});
