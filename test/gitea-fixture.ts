// A process that starts a Gitea and ends as FIXTURE_MODE says (gitea-helper.test.ts).
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { noDocker, startGitea } from "./gitea.ts";

async function start() {
	const gitea = await startGitea();
	const list = spawnSync("tea", ["login", "list", "--output", "json"], { env: gitea.env, encoding: "utf8" });
	const logins: string[] = [];
	for (const { name } of JSON.parse(list.stdout) as { name: string }[]) {
		const who = spawnSync("tea", ["api", "--login", name, "/user"], { env: gitea.env, encoding: "utf8" });
		logins.push(JSON.parse(who.stdout).login);
	}
	const { container, volume, config } = gitea;
	console.log(`STARTED ${JSON.stringify({ container, volume, config, logins })}`);
	return gitea;
}

if (process.env.FIXTURE_MODE === "fail") {
	test("a test that fails with its Gitea up", { skip: noDocker }, async () => {
		await start();
		throw new Error("meant to fail");
	});
} else {
	const gitea = await start();
	if (process.env.FIXTURE_MODE === "stop") await gitea.stop();
	else setInterval(() => {}, 1000);
}
