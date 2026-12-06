/**
 * pi-web-access without its page fetcher and source checker: `web_fetch` is the one way to fetch a
 * page, and the package keeps its search, stored-result reader and `web_enable` loader.
 *
 * The package registers through a view of `pi` that drops `fetch_content` and `source_check`. Its
 * loader still counts them among its tools, so the view reports them registered and tracks their
 * active state apart from Pi's; the loader's prompt line and result stop naming them.
 */
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
// @ts-expect-error pi-web-access ships its bundle without type declarations.
import webAccess from "pi-web-access/dist/index.js";

const DROPPED = ["fetch_content", "source_check"];
const DROPPED_CAPABILITIES = /, (?:source checking|content fetching)/g;
const kept = (name: string) => !DROPPED.includes(name);

export default function (pi: ExtensionAPI): void {
	let droppedActive: string[] = [];
	const view: Partial<ExtensionAPI> = {
		registerTool: (tool: ToolDefinition<any, any>) => {
			if (kept(tool.name)) pi.registerTool(tool.name === "web_enable" ? loader(tool) : tool);
		},
		getAllTools: () => [...pi.getAllTools(), ...DROPPED.map((name) => ({ name }) as ReturnType<ExtensionAPI["getAllTools"]>[number])],
		getActiveTools: () => [...pi.getActiveTools(), ...droppedActive],
		setActiveTools: (names: string[]) => {
			droppedActive = names.filter((name) => !kept(name));
			pi.setActiveTools(names.filter(kept));
		},
	};
	webAccess(new Proxy(pi, { get: (target, key) => view[key as keyof ExtensionAPI] ?? bound(target, key) }));
}

function bound(target: object, key: string | symbol): unknown {
	const value = Reflect.get(target, key);
	return typeof value === "function" ? value.bind(target) : value;
}

/** web_enable, minus the dropped tools in its prompt line and its "Enabled: …" result. */
function loader(tool: ToolDefinition<any, any>): ToolDefinition<any, any> {
	return {
		...tool,
		promptSnippet: tool.promptSnippet?.replace(DROPPED_CAPABILITIES, ""),
		async execute(...args) {
			const result = await tool.execute(...args);
			const enabled: string[] | undefined = result.details?.enabled;
			if (!enabled) return result;
			const names = enabled.filter(kept);
			return { ...result, content: [{ type: "text", text: `Enabled: ${names.join(", ")}.` }], details: { ...result.details, enabled: names } };
		},
	};
}
