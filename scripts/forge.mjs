// What scripts/bin/forge runs. Installed from npm, forge lies under node_modules, where Node refuses to strip types,
// so they are stripped here.
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";

registerHooks({
	load(url, context, nextLoad) {
		if (!url.endsWith(".ts")) return nextLoad(url, context);
		return { format: "module", source: stripTypeScriptTypes(readFileSync(new URL(url), "utf8")), shortCircuit: true };
	},
});
await import("./forge.ts");
