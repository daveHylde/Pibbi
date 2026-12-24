// What scripts/bin/forge runs. Installed from npm, forge lies under node_modules, where Node refuses to strip types,
// so they are stripped here. That takes half of a call's time and scripts call forge thousands of times, so the result
// is kept in the user's cache directory, under a name made of the source and the Node version.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

function stripped(text) {
	let file;
	try {
		const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pibbi", "forge");
		file = join(dir, createHash("sha256").update(`${process.version}\n${text}`).digest("hex"));
		return readFileSync(file, "utf8");
	} catch {
		// Not kept yet, or no cache directory to be had.
	}
	const source = stripTypeScriptTypes(text);
	if (!file) return source;
	const own = `${file}.${process.pid}`;
	try {
		mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
		// Renamed into place, so another forge never reads half a file.
		writeFileSync(own, source, { mode: 0o600 });
		renameSync(own, file);
	} catch {
		// A cache that cannot be written only costs time.
		try {
			rmSync(own, { force: true });
		} catch {}
	}
	return source;
}

registerHooks({
	load(url, context, nextLoad) {
		if (!url.endsWith(".ts")) return nextLoad(url, context);
		return { format: "module", source: stripped(readFileSync(new URL(url), "utf8")), shortCircuit: true };
	},
});
await import("./forge.ts");
