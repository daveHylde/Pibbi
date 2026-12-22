import { registerHooks, stripTypeScriptTypes } from "node:module";

/** Node strips no types under node_modules: this does it for the `@juicesharp` packages, which ship TypeScript. */
export function stripJuicesharp(): void {
	registerHooks({
		load(url, context, nextLoad) {
			if (!url.includes("/node_modules/@juicesharp/") || !url.endsWith(".ts")) return nextLoad(url, context);
			const loaded = nextLoad(url, { ...context, format: "module" });
			return { ...loaded, format: "module", source: stripTypeScriptTypes(String(loaded.source)) };
		},
	});
}
