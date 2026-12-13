/**
 * Pibbi's settings shape and its one write path.
 *
 * Every Pibbi setting (`pibbi.profile`, `pibbi.onboard`, …) is persisted into the
 * agent directory's `settings.json`, and a switch patches exactly one key under
 * `pibbi`: Pi's own settings, the user's resource filters, sibling Pibbi
 * settings and the user's edited definitions are written back as they were
 * read. A file that is not a JSON object throws, so a bad config is never
 * rewritten.
 *
 * `nextSettingsContent` is a pure function of the file's text, so the write path
 * is unit-tested without touching the file system.
 */

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `pibbi` object of a settings object, or an empty one when it declares none. */
export function pibbiSettings(settings: Record<string, unknown> | undefined): Record<string, unknown> {
	const pibbi = isRecord(settings) ? settings.pibbi : undefined;
	return isRecord(pibbi) ? pibbi : {};
}

/** The agent directory Pibbi's files live in: `PI_CODING_AGENT_DIR`, else `~/.pi/agent`. */
export function agentDirPath(agentDir?: string): string {
	return typeof agentDir === "string" && agentDir.trim() !== ""
		? agentDir.trim()
		: path.join(os.homedir(), ".pi", "agent");
}

/** Settings file a Pibbi switch persists to: the agent directory's `settings.json`. */
export function settingsFilePath(agentDir?: string): string {
	return path.join(agentDirPath(agentDir), "settings.json");
}

/** The settings file with `patch` merged over its `pibbi` object and every other key left as it was. */
export function nextSettingsContent(content: string, patch: Record<string, unknown>): string {
	const parsed: unknown = content.trim() === "" ? {} : JSON.parse(content);
	if (!isRecord(parsed)) throw new Error("settings.json does not hold a JSON object");
	const pibbi = { ...(isRecord(parsed.pibbi) ? parsed.pibbi : {}), ...patch };
	return `${JSON.stringify({ ...parsed, pibbi }, null, 2)}\n`;
}

/** Persist a `pibbi` patch, creating the settings file when the agent directory has none. */
export async function writeSettings(file: string, patch: Record<string, unknown>): Promise<void> {
	let content = "";
	try {
		content = await fs.readFile(file, "utf8");
	} catch (error) {
		if ((error as { code?: string }).code !== "ENOENT") throw error;
	}
	const next = nextSettingsContent(content, patch);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, next);
}
