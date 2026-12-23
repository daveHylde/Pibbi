// Run by tool-rows-mouse.test.ts. tool-rows.ts uses syntax Node cannot strip, so jiti loads it, as in pi.
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { Container } = await jiti.import("@earendil-works/pi-tui");
await jiti.import("../extensions/tool-rows.ts");

const hits = [];
const block = (name) => ({
	render: () => [name, name],
	invalidate: () => {},
	handleMouse: (e) => {
		hits.push(`${name}${e.y}`);
		return { handled: true };
	},
});
const outer = new Container();
const transcript = new Container();
transcript.__transcript = true;
for (const name of ["a", "b", "c"]) transcript.addChild(block(name));
outer.addChild({ render: () => ["header"], invalidate: () => {} });
outer.addChild(transcript);
const height = outer.render(40).length;
if (!transcript.childLines?.parts) throw new Error("the transcript was not rendered through tool-rows' patch");

const seen = {};
for (const type of ["move", "press", "click", "wheel"]) {
	hits.length = 0;
	for (let y = 0; y < height; y++) outer.handleMouse({ type, button: "left", x: 1, y, width: 40, height });
	seen[type] = [...hits];
}
process.stdout.write(JSON.stringify(seen));
