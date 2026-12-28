/** Puts scripts/bin (`forge`, `pibbi-update`) on the PATH of the session, and so of every command and subagent it starts. */
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = join(fileURLToPath(import.meta.url), "../../scripts/bin");

export default function () {
	const path = (process.env.PATH ?? "").split(delimiter);
	if (!path.includes(BIN)) process.env.PATH = [BIN, ...path].join(delimiter);
}
