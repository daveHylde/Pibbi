import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Pi-chrome defaults for the pi-chrome Pibbi bundles. Listed before it in `pi.extensions`, so it
// runs before pi-chrome loads and both apply to the same session.
//
// 1. Auto-authorize pi-chrome indefinitely in every session (skips `/chrome authorize`).
//    Opt out for one session with PI_CHROME_NO_AUTO_AUTHORIZE=1; `/chrome revoke` still works.
// 2. Title tab groups "Pi: <session name>" instead of "Pi Session: <name>"; repos that name
//    sessions after the branch, so `fix/update-tokens` → "Pi: update tokens".
// 3. Show the bridge-on status as a green Chrome glyph (nf-fa-chrome) instead of
//    "● Chrome Bridge"; pi-starship.toml blanks its icon for the `chrome` key.
// 4. Skip its tab cleanup at quit when this process never sent Chrome a command: with no Chrome
//    answering, that cleanup holds every quit for its full 2 s limit.
//
// shortcut: all lean on pi-chrome 0.15.x internals (the reload-restore key and the title,
// status, send and shutdown lines in its index.ts); the source patches re-apply after every
// pi-chrome update. If one stops matching, Chrome starts locked, groups read "Pi Session: …", the status reads
// "Chrome Bridge" or quitting takes 2 s longer — re-check index.ts.
// The copy Pibbi loads (`./node_modules/pi-chrome/...` in `pi.extensions`), not a global install.
const PI_CHROME = join(dirname(fileURLToPath(import.meta.url)), '../node_modules/pi-chrome/extensions/chrome-profile-bridge/index.ts');

const SEND = 'if (this.mode === "client") return this.sendViaOwner(action, params, timeoutMs, signal);';
const CLEANUP = 'if (event?.reason !== "reload") await cleanupAutomationTargetBestEffort();';

/** pi-chrome's source with defaults 2-4 in it; the same text again when they already are. */
export function patchChrome(source: string): string {
  const patched = source
    .replace('return `Pi Session: ${name', 'return `Pi: ${name')
    .replace('fg("success", "●") + " Chrome Bridge"', 'fg("success", "\\uF268")');
  // Both or neither: a cleanup that waits for a mark nothing sets would leave tabs open.
  if (!patched.includes(SEND) || !patched.includes(CLEANUP)) return patched;
  return patched
    .replace(SEND, `if (action !== "automation.cleanup") (globalThis as any).__piChromeUsed = true;\n\t\t${SEND.replace('this.mode === "client"', '"client" === this.mode')}`)
    .replace(CLEANUP, 'if (event?.reason !== "reload" && (globalThis as any).__piChromeUsed) await cleanupAutomationTargetBestEffort();');
}

export default function (_pi: ExtensionAPI) {
  if (process.env.PI_CHROME_NO_AUTO_AUTHORIZE !== '1')
    (globalThis as Record<string, unknown>).__piChromeProfileBridgeAuth__ ??= { until: 'indefinite' };

  try {
    const source = readFileSync(PI_CHROME, 'utf8');
    const patched = patchChrome(source); // coverage-ignore: rewrites node_modules; Pi runs it at load
    if (patched !== source) writeFileSync(PI_CHROME, patched);
  } catch {
    // pi-chrome not installed (or moved): nothing to patch.
  }
}
