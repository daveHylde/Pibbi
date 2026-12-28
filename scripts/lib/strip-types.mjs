// Imported by forge.mjs and update.mjs before their `.ts` entry. Installed from npm, Pibbi lies under node_modules, where
// Node refuses to strip types, so they are stripped here. That takes half of a call's time and scripts call forge
// thousands of times, so the result is kept in the user's cache directory, under a name made of the source and the Node
// version.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { isAbsolute, join } from "node:path";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// Only an absolute path: a relative one would run what the repository forge is called in put there.
const cache = [process.env.XDG_CACHE_HOME ?? "", join(process.env.HOME ?? "", ".cache")].find(isAbsolute);
const dir = cache && join(cache, "pibbi", "forge");

function stripped(text) {
	if (!dir) return stripTypeScriptTypes(text);
	const file = join(dir, sha256(`${process.version}\n${text}`));
	try {
		// The first line is the hash of the rest: a file damaged by a crash or a full disk is made again.
		const kept = readFileSync(file, "utf8");
		const source = kept.slice(65);
		if (kept.slice(0, 65) === `${sha256(source)}\n`) return source;
	} catch {
		// Not kept yet, or a cache that cannot be read.
	}
	const source = stripTypeScriptTypes(text);
	const own = `${file}.${process.pid}`;
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		// Renamed into place, so another call never reads half a file.
		writeFileSync(own, `${sha256(source)}\n${source}`, { mode: 0o600 });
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
