/**
 * What `heavy-away.ts send` and `serve` say to each other over the ssh connection (spec #684): frames of 1 byte type,
 * 4 bytes length and a body. `c` is a control message in JSON, `o` and `e` the job's stdout and stderr, `r` the bytes
 * of the result file the `file` message before it names. Each end's first message is `hello` with the protocol version;
 * both send a beat every 5 seconds and take the other for lost after 30 without a byte.
 *
 *   send: hello, job, then per try: wait, code, run; cancel at any time
 *   serve: hello, repo | skip, then per try: room, ready | full | skip, started | full | skip, file…, done; stopped after cancel
 */
import type { Readable, Writable } from "node:stream";

/** Raise when a message changes its meaning: two machines that differ do not share jobs. */
export const PROTOCOL = 1;

/** A second in milliseconds; tests shorten every wait by it. */
export const second = (env: NodeJS.ProcessEnv = process.env) => Number(env.HEAVY_AWAY_SECOND_MS) || 1000;

export interface Message {
	t: string;
	[key: string]: unknown;
}

export type Frame = { type: "c"; message: Message } | { type: "o" | "e" | "r"; body: Buffer };

const MAX = 256 * 1024 * 1024;

export class Wire {
	/** Aborted when the other end said `cancel`, or is gone. */
	readonly stop = new AbortController();
	/** The connection is over: closed, or silent too long. */
	gone = false;
	#out: Writable;
	#frames: Frame[] = [];
	#wake: (() => void) | undefined;
	#heard = Date.now();
	#timers: NodeJS.Timeout[];

	constructor(input: Readable, output: Writable, unit = second()) {
		this.#out = output;
		let buffered: Buffer[] = [];
		let length = 0;
		let need = 5;
		input.on("data", (chunk: Buffer) => {
			this.#heard = Date.now();
			buffered.push(chunk);
			length += chunk.length;
			while (length >= need) {
				let all = buffered.length === 1 ? buffered[0]! : Buffer.concat(buffered);
				const size = all.readUInt32BE(1);
				if (size > MAX) return this.close();
				need = 5 + size;
				if (all.length >= need) {
					this.#take(String.fromCharCode(all[0]!), all.subarray(5, need));
					all = all.subarray(need);
					need = 5;
				}
				buffered = [all];
				length = all.length;
			}
		});
		input.on("end", () => this.close());
		input.on("error", () => this.close());
		output.on("error", () => this.close());
		this.#timers = [
			setInterval(() => this.send({ t: "beat" }), 5 * unit),
			setInterval(() => Date.now() - this.#heard > 30 * unit && this.close(), unit),
		];
		this.send({ t: "hello", v: PROTOCOL });
	}

	#take(type: string, body: Buffer) {
		if (type === "c") {
			let message: Message;
			try {
				message = JSON.parse(body.toString());
			} catch {
				return this.close();
			}
			if (message.t === "beat") return;
			if (message.t === "cancel") this.stop.abort();
			this.#frames.push({ type, message });
		} else if (type === "o" || type === "e" || type === "r") this.#frames.push({ type, body: Buffer.from(body) });
		else return this.close();
		this.#wake?.();
	}

	send(message: Message) {
		this.write("c", Buffer.from(JSON.stringify(message)));
	}

	write(type: Frame["type"], body: Buffer) {
		if (this.gone || !this.#out.writable) return;
		const head = Buffer.alloc(5);
		head.write(type);
		head.writeUInt32BE(body.length, 1);
		this.#out.write(Buffer.concat([head, body]));
	}

	/** The next frame; undefined once the connection is over. One reader at a time. */
	async next(): Promise<Frame | undefined> {
		while (!this.#frames.length && !this.gone) await new Promise<void>((resolve) => (this.#wake = resolve));
		return this.#frames.shift();
	}

	/** The next control message; data frames are dropped. */
	async message(): Promise<Message | undefined> {
		for (let frame = await this.next(); frame; frame = await this.next()) if (frame.type === "c") return frame.message;
		return undefined;
	}

	close() {
		if (this.gone) return;
		this.gone = true;
		for (const timer of this.#timers) clearInterval(timer);
		this.stop.abort();
		this.#wake?.();
	}
}

/** Waits, or less when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve();
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal?.addEventListener("abort", done);
	});
}

/** Replaces `from` with `to` in a stream of chunks, also where `from` is split over two. */
export function replacer(from: string, to: string) {
	const needle = Buffer.from(from);
	const other = Buffer.from(to);
	let carry = Buffer.alloc(0);
	return {
		push(chunk: Buffer): Buffer {
			let data = Buffer.concat([carry, chunk]);
			const out: Buffer[] = [];
			for (let at = data.indexOf(needle); at >= 0; at = data.indexOf(needle)) {
				out.push(data.subarray(0, at), other);
				data = data.subarray(at + needle.length);
			}
			// Hold back an end that may be the start of `from`.
			let held = Math.min(needle.length - 1, data.length);
			while (held && !data.subarray(data.length - held).equals(needle.subarray(0, held))) held--;
			out.push(data.subarray(0, data.length - held));
			carry = Buffer.from(data.subarray(data.length - held));
			return Buffer.concat(out);
		},
		end(): Buffer {
			const rest = carry;
			carry = Buffer.alloc(0);
			return rest;
		},
	};
}
