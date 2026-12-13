import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
const SETTINGS_PATH = join(homedir(), ".pi", "remote", "settings.json");
export const DEFAULT_RELAY_URL = "ws://localhost:3000";
export async function loadSettings() {
    try {
        const raw = await readFile(SETTINGS_PATH, "utf8");
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object")
            return {};
        return parsed;
    }
    catch {
        return {};
    }
}
export async function saveSettings(settings) {
    await mkdir(dirname(SETTINGS_PATH), { recursive: true });
    await writeFile(SETTINGS_PATH, JSON.stringify(settings, null, 2));
}
/** Returns saved relay URL, env override, or default. */
export async function getRelayUrl() {
    const settings = await loadSettings();
    if (settings.relay_url)
        return settings.relay_url;
    const env = process.env["REMOTE_PI_RELAY"];
    if (env)
        return env;
    return DEFAULT_RELAY_URL;
}
export async function setRelayUrl(url) {
    const settings = await loadSettings();
    settings.relay_url = url;
    await saveSettings(settings);
}
export function validateRelayUrl(url) {
    if (!url)
        return { ok: false, reason: "URL is empty" };
    let parsed;
    try {
        parsed = new URL(url);
    }
    catch {
        return { ok: false, reason: "malformed URL" };
    }
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
        return { ok: false, reason: `expected ws:// or wss://, got ${parsed.protocol}` };
    }
    return { ok: true };
}
//# sourceMappingURL=settings.js.map