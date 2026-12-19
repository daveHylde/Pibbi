// A minimal language server for tests: answers initialize, documentSymbol, references and
// shutdown, and appends one line to the log file named by argv[2] on every start.
// argv[3] "load:<ms>" reports a work-done progress 300 ms after `initialized` (as real servers
// do) that ends <ms> later
// ("load:never" never ends); until it ends, references only knows the queried file.
// After `initialized` it asks for the "fake.flag" setting and logs the answer as `config <json>`;
// it logs a pushed workspace/didChangeConfiguration as `pushed <json settings>`.
// A pulled textDocument/diagnostic reports one error, "fake broke", on the file's first line.
import { appendFileSync } from "node:fs";

appendFileSync(process.argv[2], "start\n");

let buf = Buffer.alloc(0);
function send(message) {
	const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
	process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
	process.stdout.write(body);
}

const load = /^load:(\w+)$/.exec(process.argv[3] ?? "")?.[1];
let loaded = load === undefined;
const location = (line) => ({ uri: "file:///ws/a.fake", range: { start: { line, character: 0 }, end: { line, character: 1 } } });

process.stdin.on("data", (chunk) => {
	buf = Buffer.concat([buf, chunk]);
	for (;;) {
		const end = buf.indexOf("\r\n\r\n");
		if (end < 0) return;
		const length = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())[1]);
		if (buf.length < end + 4 + length) return;
		const message = JSON.parse(buf.subarray(end + 4, end + 4 + length).toString());
		buf = buf.subarray(end + 4 + length);
		if (message.method === "exit") process.exit(0);
		if (message.method === "workspace/didChangeConfiguration")
			appendFileSync(process.argv[2], `pushed ${JSON.stringify(message.params.settings)}\n`);
		if (message.id === 9001 && message.method === undefined) {
			appendFileSync(process.argv[2], `config ${JSON.stringify(message.result)}\n`);
			continue;
		}
		if (message.method === "initialized")
			send({ id: 9001, method: "workspace/configuration", params: { items: [{ section: "fake.flag" }] } });
		if (message.method === "initialized" && load !== undefined) {
			setTimeout(() => {
				send({ method: "$/progress", params: { token: "load", value: { kind: "begin", title: "Loading" } } });
				if (load !== "never")
					setTimeout(() => {
						loaded = true;
						send({ method: "$/progress", params: { token: "load", value: { kind: "end" } } });
					}, Number(load));
			}, 300);
		}
		if (message.id === undefined) continue;
		const result =
			message.method === "initialize"
				? { capabilities: { documentSymbolProvider: true, referencesProvider: true } }
				: message.method === "textDocument/documentSymbol"
					? []
					: message.method === "textDocument/diagnostic"
						? { kind: "full", items: [{ range: location(0).range, severity: 1, message: "fake broke" }] }
						: message.method === "textDocument/references"
						? loaded
							? [location(0), location(1), location(2)]
							: [location(0)]
						: null;
		send({ id: message.id, result });
	}
});
