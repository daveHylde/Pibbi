import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Pi-chrome defaults. Installed globally by the host setup (`/pibbi-setup`):
// ~/.pi/agent/extensions/. Runs before pi-chrome loads, so both apply to the same session.
//
// 1. Auto-authorize pi-chrome indefinitely in every session (skips `/chrome authorize`).
//    Opt out for one session with PI_CHROME_NO_AUTO_AUTHORIZE=1; `/chrome revoke` still works.
// 2. Title tab groups "Pi: <session name>" instead of "Pi Session: <name>"; repos that name
//    sessions after the branch, so `fix/update-tokens` → "Pi: update tokens".
// 3. Show the bridge-on status as a green Chrome glyph (nf-fa-chrome) instead of
//    "● Chrome Bridge"; pi-starship.toml blanks its icon for the `chrome` key.
//
// shortcut: all lean on pi-chrome 0.15.x internals (the reload-restore key and the title and
// status lines in its index.ts); the source patches re-apply after every pi-chrome update. If
// one stops matching, Chrome starts locked, groups read "Pi Session: …" or the status reads
// "Chrome Bridge" — re-check index.ts.
const PI_CHROME = join(homedir(), '.pi/agent/npm/node_modules/pi-chrome/extensions/chrome-profile-bridge/index.ts');

export default function (_pi: ExtensionAPI) {
  if (process.env.PI_CHROME_NO_AUTO_AUTHORIZE !== '1')
    (globalThis as Record<string, unknown>).__piChromeProfileBridgeAuth__ ??= { until: 'indefinite' };

  try {
    const source = readFileSync(PI_CHROME, 'utf8');
    const patched = source
      .replace('return `Pi Session: ${name', 'return `Pi: ${name')
      .replace('fg("success", "●") + " Chrome Bridge"', 'fg("success", "\\uF268")');
    if (patched !== source) writeFileSync(PI_CHROME, patched);
  } catch {
    // pi-chrome not installed (or moved): nothing to patch.
  }
}
