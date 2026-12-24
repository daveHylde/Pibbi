import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const FORGE = fileURLToPath(new URL("../bin/forge", import.meta.url));

/**
 * `forge` on a repository named in the arguments (`--repo`, or GitHub's `-F owner=`): run from `/`, where no remote can
 * send GitHub's `owner/name` to another forge. A Gitea repo's name has its host, which picks it.
 */
export const runForge = (args: string[], options: { timeout: number; maxBuffer?: number; input?: string; env?: NodeJS.ProcessEnv }) =>
	spawnSync(FORGE, args, { cwd: "/", env: { ...process.env, GH_REPO: "" }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
