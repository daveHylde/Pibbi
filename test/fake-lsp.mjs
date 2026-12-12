// A minimal language server for tests: answers initialize, documentSymbol and shutdown,
// and appends one line to the log file named by argv[2] on every start.
import { appendFileSync } from "node:fs";

appendFileSync(process.argv[2], "start\n");

let buf = Buffer.alloc(0);
function send(message) {
	const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
	process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
	process.stdout.write(body);
}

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
		if (message.id === undefined) continue;
		const result = message.method === "initialize" ? { capabilities: { documentSymbolProvider: true } } : message.method === "textDocument/documentSymbol" ? [] : null;
		send({ id: message.id, result });
	}
});
