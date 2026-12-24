#!/usr/bin/env -S node --experimental-strip-types
/**
 * David's approvals of the specs and standalone tickets a repo may start (spec #686). An issue is approved while it has
 * an entry that has not ended (the retro adds one for a fix of its own, retro-own.ts); ended entries stay as the history of what ran. Read by dispatch.sh, start.sh and
 * work-order.ts.
 *
 *   approvals.ts read                       {repo, file, present, entries}
 *   approvals.ts approve [--how <text>] <issue>…
 *   approvals.ts adopt <issue>…             "was running": only issues with no entry at all; writes the record even for none
 *   approvals.ts started <issue>…           when its session started
 *   approvals.ts withdraw|finish <issue>…   ends the approval; nothing changes when one of them has none
 *
 * Each with [--repo <owner/name>], else the checkout's origin. The file is
 * ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/dispatch/<owner_repo>.approvals.json. Exit 1: it cannot be read or
 * written (a malformed one is never repaired or overwritten); 2: usage.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { locked } from "./lock.ts";
import { originRepo, readIfThere } from "./work-order.ts";

export type Approval = { issue: number; approved: string; how: string; started?: string; ended?: string; end?: "withdrawn" | "finished" };

export const approvalsFile = (repo: string, env = process.env) =>
	join(env.XDG_STATE_HOME || join(homedir(), ".local/state"), "herr-nilsson", "dispatch", `${repo.toLowerCase().replaceAll("/", "_")}.approvals.json`);

const date = (value: unknown) => typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && !Number.isNaN(Date.parse(value));
const entryOk = (e: Approval) =>
	Number.isInteger(e?.issue) && e.issue > 0 && date(e.approved) && typeof e.how === "string" && (e.started === undefined || date(e.started)) &&
	(e.ended === undefined ? e.end === undefined : date(e.ended) && (e.end === "withdrawn" || e.end === "finished"));

export const active = (entries: Approval[]) => new Set(entries.filter((e) => !e.ended).map((e) => e.issue));

/** The record's entries; undefined when there is no record. Throws on one it cannot read whole. */
export function readApprovals(file: string): Approval[] | undefined {
	const text = readIfThere(file);
	if (text === undefined) return undefined;
	const bad = () => new Error(`${file} is not an approval record`);
	let record: { version?: number; entries?: Approval[] };
	try {
		record = JSON.parse(text) as typeof record;
	} catch {
		throw bad();
	}
	const entries = record?.version === 1 ? record.entries : undefined;
	if (!Array.isArray(entries) || !entries.every(entryOk) || active(entries).size < entries.filter((e) => !e.ended).length) throw bad();
	return entries;
}

/** Changes the record with no other writer in between, written whole through a rename. */
function change(repo: string, edit: (entries: Approval[]) => Approval[]) {
	const file = approvalsFile(repo);
	mkdirSync(dirname(file), { recursive: true });
	locked(`${file}.lock`, () => {
		const entries = edit(readApprovals(file) ?? []);
		writeFileSync(`${file}.new`, `${JSON.stringify({ version: 1, repo, entries }, null, "\t")}\n`);
		renameSync(`${file}.new`, file);
	});
}

function apply(command: string, repo: string, issues: number[], how: string, at: string) {
	change(repo, (entries) => {
		const own = (n: number) => entries.find((e) => e.issue === n && !e.ended);
		if (command === "approve") for (const issue of issues) own(issue) || entries.push({ issue, approved: at, how });
		else if (command === "adopt") for (const issue of issues) entries.some((e) => e.issue === issue) || entries.push({ issue, approved: at, how: "was running", started: at });
		else {
			const found = issues.map((n) => {
				const entry = own(n);
				if (!entry) throw new Error(`#${n} has no approval in ${repo}`);
				return entry;
			});
			for (const entry of found) {
				if (command === "started") entry.started ??= at;
				else Object.assign(entry, { ended: at, end: command === "withdraw" ? "withdrawn" : "finished" });
			}
		}
		return entries;
	});
}

export function main(args: string[]): number {
	const rest = [...args];
	const take = (flag: string) => {
		const at = rest.indexOf(flag);
		return at < 0 ? undefined : rest.splice(at, 2)[1];
	};
	const named = take("--repo");
	const how = take("--how") || "given to --approve";
	const [command = "", ...targets] = rest;
	const issues = targets.map((t) => Number(/^#?([1-9]\d*)$/.exec(t)?.[1]));
	const some = ["approve", "started", "withdraw", "finish"].includes(command) && issues.length > 0;
	if (!(some || command === "adopt" || (command === "read" && !issues.length)) || !issues.every((n) => n > 0)) {
		console.error("usage: approvals.ts read | approve [--how <text>] <issue>… | adopt <issue>… | started|withdraw|finish <issue>…, each with [--repo <owner/name>]");
		return 2;
	}
	try {
		const repo = named ?? originRepo();
		if (command === "read") {
			const file = approvalsFile(repo);
			let entries: Approval[] | undefined;
			let error: string | undefined;
			try {
				entries = readApprovals(file);
			} catch (e) {
				error = (e as Error).message;
			}
			console.log(JSON.stringify({ repo, file, present: entries !== undefined, entries: entries ?? [], error }));
			if (error) throw new Error(error);
		} else apply(command, repo, issues, how, new Date().toISOString());
		return 0;
	} catch (error) {
		console.error(`approvals: ${(error as Error).message}`);
		return 1;
	}
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
