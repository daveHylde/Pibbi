# Third-party notices

Pibbi vendors third-party work it does not own. Everything below keeps its
original license and copyright.

`test/vendor-baseline.json` hashes every third-party file under `vendor/`, so a
patch or refresh fails `test/provider-agnostic.test.ts` until it is recorded
below; then rerun the tests with `UPDATE_VENDOR_BASELINE=1` to accept it.

On an upstream release, the weekly `vendor-drift` workflow notices.
`scripts/vendor-drift.ts` reads every section below with a `Vendored into:` line:
the npm version its Source line names (else the `upstream vX` of its
`Vendored commit:` line, against the repo's latest GitHub release), and every
GitHub issue or PR the section or the package's `PATCHES.md` links. It keeps one
open issue titled "Vendor drift" (label `ready-for-agent`) with a line per
package behind upstream (current → latest, changelog link) and each patch whose
linked issue closed as completed or whose PR merged; when nothing has drifted it
closes that issue. So keep those lines in that shape, and link a patch's upstream
issue by its full GitHub URL. Run it locally with
`node --experimental-strip-types scripts/vendor-drift.ts`.

## narumiruna's pi-starship

- Source: <https://github.com/narumiruna/pi-extensions>, directory `packages/pi-starship`
  (npm [`@narumitw/pi-starship`](https://www.npmjs.com/package/@narumitw/pi-starship) 0.68.1)
- License: MIT, Copyright (c) 2026 narumiruna — full text in
  [`vendor/pi-starship/LICENSE`](vendor/pi-starship/LICENSE)
- Vendored commit: `672e151a038e98eca787bb605dbe7f9ae5d55c4b` (2026-12-01, upstream
  v0.68.1, npm published 2026-12-02)
- Vendored into: `vendor/pi-starship/`

pi-starship is the statusline: it renders Pi's footer from Starship-style TOML,
with provider, model, thinking level, context, directory and branch modules, and
`/starship` to configure it. Pibbi ships the published tree — `src/`, the
**generated** `dist/`, `skills/`, `package.json`, `README.md`, `CHANGELOG.md`,
`LICENSE` and `NOTICES.md`, the lot npm publishes — declares its five runtime
dependencies (`@narumitw/pi-tui-kit`, `re2js`, `semver`, `smol-toml`, `yaml`) in
the root manifest, and registers its own entry `./vendor/pi-starship/dist/index.ts`,
since Pi reads Pibbi's manifest and not a nested package's. The vendored
`skills/` stays for `/starship`'s settings chat but is not in Pibbi's skill index.

No fork: the upstream repository is untouched, Pibbi tracks a commit, and the
three patches below are re-applied by a checked-in script.

### The three local patches

All are recorded in `scripts/patch-starship.mjs`, which applies them by
content — `dist/` filenames are hashed by upstream's build, so a patch cannot
name a file — and fails loudly when a refresh moves an anchor away. The smoke
asserts the vendored tree is patched, `npm test` asserts the script is
idempotent, and the CHANGELOG records every patch change.

- **P1 — the model card reads the registry's name** (`src/modules/model.ts` and
  its chunk). Upstream renders `model_aliases[runtime.model.id]` and otherwise
  the raw id, ignoring the `runtime.model.name` it is already holding. Pibbi's
  order: an explicit alias (a user's intent), then the registry name normalized
  by [`extensions/model-names.ts`](extensions/model-names.ts) — one copy of the
  rules, same package — then `shorten_model`/the id as upstream has it. This is
  what makes the generated `[model.model_aliases]` table unnecessary.
- **P2 — the built-in config is Pibbi's bar** (`src/config.ts` and its chunk).
  The format, the module defaults and the module choices that a machine with no
  `pi-starship.toml` renders: Pibbi's bar instead of Pi's native footer. A user
  who has a config keeps it byte for byte, and `/starship` is still the editor
  for it — Pibbi writes no config of its own.
- **P3 — remote-pi is one glyph coloured by state** (`src/pi-starship.ts`,
  `src/modules/extension-status.ts`, `dist/index.ts` and the status chunk).
  remote-pi publishes up to three emoji statuses (`📡 local (0)`, `🟢 relay`,
  `📱 <device>`); the runtime folds them into one `remote-pi` key valued by
  state, and the module draws that key as nf-md-access_point, no text, in the
  state's colour — dim local, yellow waiting, green paired, cyan active.
- **P4 — a coloured status keeps its colour** (`src/modules/render.ts`,
  `src/modules/extension-status.ts`, `dist/index.ts` and the status chunk).
  Upstream sanitizes every extension status before the module's values run,
  dropping the escapes `theme.fg` wrote, so context-nudge's yellow and red gauge
  drew in the plain module style. The render step also hands the raw statuses
  along, and the first truecolor or 256-colour foreground in a status's raw text
  becomes its style, unless the config styles that key.

Drop a patch as soon as an upstream release carries the same behavior: re-vendor,
then delete the edits.

### Refreshing the snapshot

On an upstream release, re-vendor the published tarball and record the new
commit in this file and the CHANGELOG entry, in the same commit:

```bash
V=0.69.0                                   # the release to take
npm pack @narumitw/pi-starship@$V          # → narumitw-pi-starship-$V.tgz
tar -xzf narumitw-pi-starship-$V.tgz       # → package/
rm -rf vendor/pi-starship                  # the whole tree, patches included
mv package vendor/pi-starship             # keep skills/, src/, dist/, notices
node scripts/patch-starship.mjs            # re-applies P1, P2 and P3, loud when an
                                           # anchor moved — update the script then
npm install --no-audit --no-fund           # its deps may have moved
npm test && npx tsc --noEmit && npm run smoke
```

`npm run typecheck` does not cover `vendor/` — it is upstream's tree, written for
upstream's own tsconfig. What Pibbi checks is that Pi loads it: the smoke starts a
real Pi against the package and reads the footer config back from the vendored
module. Upstream dependency ranges are declared in Pibbi's root manifest; a
refresh that changes them must update it.

## juicesharp's rpiv-ask-user-question

- Source: <https://github.com/juicesharp/rpiv-mono>, directory
  `packages/rpiv-ask-user-question` (npm
  [`@juicesharp/rpiv-ask-user-question`](https://www.npmjs.com/package/@juicesharp/rpiv-ask-user-question) 2.16.0)
- License: MIT — full text in
  [`vendor/rpiv-ask-user-question/LICENSE`](vendor/rpiv-ask-user-question/LICENSE)
- Vendored from: the published npm tarball, 2.16.0 (the repository records no
  commit for the release; a re-vendor takes the next tarball)
- Vendored into: `vendor/rpiv-ask-user-question/`

This is the extension that provides the `ask_user_question` tool: it builds the
questionnaire card and mounts it with `ctx.ui.custom()`. Pibbi ships the whole
published tree — every root module, `state/`, `tool/`, `view/`, `locales/`,
`docs/`, `package.json` and `LICENSE` — declares its one runtime dependency
(`@juicesharp/rpiv-config`) in the root manifest, and registers its entry
`./vendor/rpiv-ask-user-question/index.ts`, since Pi reads Pibbi's manifest and
not a nested package's. `@juicesharp/rpiv-i18n` stays an optional peer: without
it the card falls back to English, exactly as upstream documents.

The card is a fork, not a vendored copy, because Pi 1.7.0 gives an extension no
hook into another extension's dialog: `registerToolRenderer` draws transcript
rows, `ui_prompt_start`/`ui_prompt_end` are notification-only, themes carry
colours and no glyphs, and a second registration of an existing tool name loses
to the first. So the only way to draw the card in Pibbi's layout is to own the
card. Card interaction — keys, notes, collapse, custom answers, the submit tab —
is upstream's code, untouched.

### The ten local patches

- **P1 — the card is a full-width band** (`presentation.ts`,
  `ask-user-question.ts`, `view/card-band.ts` new, `view/option-marker.ts`).
  Upstream mounts the card in Pi's editor slot, which is as wide as the terminal
  and cannot be narrowed from inside, so the card could never line up with
  Pibbi's rows. `resolvePresentation()` returns `OVERLAY_PRESENTATION` always,
  and the overlay asks for `width: "100%"` with no `col`: the band spans the
  screen like Pi's dock and follows a terminal resize, because Pi re-resolves a
  percentage every frame while a number captured at mount would freeze it.
  `frameBand()` does the insetting — it renders the dialog at
  `cardBand(columns).inner` (the transcript's 3-cell icon column plus its
  75-cell center, from
  [`extensions/tool-rows-lib.ts`](extensions/tool-rows-lib.ts)), prefixes the
  `padLeft` that puts that block where the transcript puts it, and redraws
  rule-only rows at full width so the band is not cut in half. Forcing the
  overlay also retires upstream's inline-slot guard, so its job — never *hide* a
  card that is stacked over another overlay (`/btw`), where pi-tui would pop the
  wrong overlay and leave the question's promise unsettled — moves into the
  factory, which checks `mustYieldInlineSlot(tui)` at mount and keeps the
  collapse one row tall instead (`ask-user-question.ts`).
- **P2 — option numbers move into the icon column** (`view/option-marker.ts`,
  new; `view/components/wrapping-select.ts`, `multi-select-view.ts`,
  `submit-picker.ts`).
  Upstream draws `❯ 1. Label`: pointer, number and separator inline. Pibbi draws
  the plain digit in the icon column and the label in the center column — a
  Nerd Font digit-in-box glyph reads as an anonymous square in a font that has
  the family but not the detail, and the digit is the thing the user presses —
  with `→` for the unnumbered action rows. The pointer is gone because the
  accented digit is the cursor; the description wrap width follows the new
  prefix.
- **P3 — the select theme styles the marker** (`state/build-questionnaire.ts`):
  `WrappingSelectTheme.marker` picks accent for the live row and muted for the
  rest, so `view/components/wrapping-select.ts` needs no theme functions of its
  own.
- **P4 — the chrome is one row of it per thing** (`view/dialog-builder.ts`,
  `view/components/tab-bar.ts`, `view/dialog-copy.ts`, `locales/*.json`,
  `view/tab-content-strategy.ts`, `view/components/preview/*`). Upstream's card
  is airy and its chrome is heavy: a description row under every option, a tab
  bar of three glyph vocabularies, a closing border under a footer hint that
  spells out every key twice over. Pibbi renders one plain tab line, telegraphic
  hint copy, no closing border (the dock's rule ends the band), no residual
  spacer under the footer, no notes-affordance row under the preview, and a
  preview box that fills the column instead of hugging its content. The
  height-equalising machinery the removed rows fed (`getBodyHeight`,
  `TabContentStrategy.bodyHeight`, `TabComponents.bodyHeights`) went with them.
- **P5 — the card shows everything** (`view/components/wrapping-select.ts`,
  `multi-select-view.ts`, `option-list-view.ts`, `tab-bar.ts`,
  `view/components/preview/*`, `view/dialog-builder.ts`, `view/scroll-window.ts`,
  `view/tab-content-strategy.ts`, `state/build-questionnaire.ts`). Everything the user needs to decide is on the
  card, never behind the cursor. Every option shows its description, focused or
  not, on single- and multi-select cards, and multi-select labels wrap like
  single-select ones instead of ending in `…`. Every option's preview renders in
  full in its own bordered box under its description, at the card's width:
  upstream's focused-option side pane, its stacked fallback, the 15–20-row cap
  with its "lines hidden" count, the "No preview available" placeholder and the
  row allowance the dialog fed the pane are gone (`preview-layout-decider.ts`
  deleted, `PreviewPane` is the option list). The option list has no 10-row
  window: the card grows to its content, still one height for the round (the
  tallest tab), and only a card taller than the terminal scrolls, keeping the
  focused option in view under the pinned question. The tab bar wraps between
  tabs onto as many rows as it needs, every header in full, and the dialog
  measures its rows. Parameter properties in `multi-select-view.ts` and
  `tab-content-strategy.ts` became explicit fields so `test/ask-user.test.ts`
  can load them.
- **P6 — up to 12 questions, no length caps** (`tool/types.ts`,
  `ask-user-question.ts`). `MAX_QUESTIONS` is 12 (upstream 4), so a grilling
  round fits one call; options stay 2–4. The `maxLength` caps on `header` (16)
  and `label` (60) are gone, and the field descriptions only say what each field
  is; the default tool description and guidelines drop the "concise (1-5
  words)" and side-by-side wording.
- **P7 — the optional i18n peer is imported by a non-literal specifier**
  (`state/i18n-bridge.ts`), so typechecking a test that reaches the module does
  not need `@juicesharp/rpiv-i18n` installed. Behaviour is unchanged.
- **P8 — the question is plain text** (`view/tab-content-strategy.ts`): upstream
  bolds it; a multi-paragraph question body reads better in the normal weight.
- **P9 — ↑/↓ scroll through an option taller than the card** (`view/dialog-builder.ts`,
  `state/build-questionnaire.ts`, `state/questionnaire-session.ts`): half a window per
  press until its bottom shows, then focus moves on. Since P5 shows every preview in
  full, a tall one could otherwise never scroll into view.
- **P10 — an inline card may use the terminal height less the dock** (`presentation.ts`):
  `inlineRowBudget` is `rows − INLINE_DOCK_RESERVE` (6, for Pi's status line, widgets and
  footer), at least 12; upstream caps it at 70% (`INLINE_ROW_RATIO`). The cards carry the
  whole question, so the rest of the screen only scrolled them early.

A machine that also has the npm package installed keeps the npm card: Pi keeps
the first registration, and packages load in settings order. `/pibbi doctor`
reports it as a twin and names the `pi remove` line; remove it to see Pibbi's
card.

### Refreshing the snapshot

On an upstream release, re-vendor the published tarball and record the new
version in this file and the CHANGELOG entry, in the same commit:

```bash
V=2.17.0                                                  # the release to take
npm pack @juicesharp/rpiv-ask-user-question@$V            # → juicesharp-rpiv-ask-user-question-$V.tgz
tar -xzf juicesharp-rpiv-ask-user-question-$V.tgz         # → package/
rm -rf vendor/rpiv-ask-user-question                      # the whole tree, patches included
mv package vendor/rpiv-ask-user-question                  # keep locales/, docs/, LICENSE
# re-apply P1–P10 above by hand; view/option-marker.ts and view/card-band.ts are new and keep their Pibbi headers
npm install --no-audit --no-fund                          # its deps may have moved
npm test && npx tsc --noEmit && npm run smoke
```

`npm run typecheck` does not cover `vendor/` — it is upstream's tree, written for
upstream's own tsconfig, and it typechecks against the pi-tui typings of the
release it was published with. What Pibbi checks is that the patches survive:
`test/ask-user.test.ts` asserts the band geometry at several widths, the
padding and edge-to-edge rules `frameBand()` draws, the plain-digit markers, and
P5–P6: descriptions and previews on every option, wrapped tabs and labels, no row
cap, and the 12-question schema;
the smoke asserts a real Pi offers `ask_user_question` from the vendored entry.

## lnilluv's pi-opencode-go-rotation

- Source: <https://github.com/lnilluv/pi-opencode-go-rotation> (npm
  [`@lnilluv/pi-opencode-go-rotation`](https://www.npmjs.com/package/@lnilluv/pi-opencode-go-rotation) 1.5.3)
- License: MIT, Copyright (c) 2026 lnilluv — full text in
  [`vendor/pi-opencode-go-rotation/LICENSE`](vendor/pi-opencode-go-rotation/LICENSE)
- Vendored from: the published npm tarball, 1.5.3 (its built `dist/`, the only
  tree upstream publishes)
- Vendored into: `vendor/pi-opencode-go-rotation/`

Rotates OpenCode Go API keys on a 429 or a silent stream stall, and owns the
`/opencode` command that manages the keys. It has no runtime dependencies; Pibbi
registers `./vendor/pi-opencode-go-rotation/dist/index.js` in its manifest, so a
second copy in `settings.json` `packages` (the npm package or the old local path
fork) double-rotates and `/pibbi doctor` reports it as a twin.

The copy carries eight local patches to the stall watchdog — a stall is not a
key-health signal, it rotates once and re-arms the turn with `Continue.` — all in
`dist/index.js` (plus one line in `dist/index.d.ts`). Each is listed, with the
failure it fixes, in
[`vendor/pi-opencode-go-rotation/PATCHES.md`](vendor/pi-opencode-go-rotation/PATCHES.md),
which also holds the refresh recipe. `npm run typecheck` does not cover it; the
smoke loads it in a real Pi and asserts `/opencode` registers once, from `vendor/`.

## Jacob Moura's remote-pi

- Source: <https://github.com/jacobaraujo7/remote_pi> (`pi-extension/`; npm
  [`remote-pi`](https://www.npmjs.com/package/remote-pi) 0.7.0)
- License: MIT, Copyright (c) 2026 Jacob Moura — full text in
  [`vendor/remote-pi/LICENSE`](vendor/remote-pi/LICENSE)
- Vendored from: the published npm tarball, 0.7.0 (its built `dist/`, the only
  tree upstream publishes, plus `skills/`, `service-templates/` and `docs/`,
  which `dist/` reads relative to itself)
- Vendored into: `vendor/remote-pi/`

The agent mesh and phone relay. Pibbi registers `./vendor/remote-pi/dist` in its
manifest. remote-pi's runtime dependencies (`@modelcontextprotocol/sdk`,
`@napi-rs/keyring`, `@noble/ed25519`, `croner`, `qrcode-terminal`, `ws`, `zod`)
are Pibbi `dependencies` at upstream's ranges, so `vendor/` resolves them;
`typebox` and the `@earendil-works/*` packages come from Pi.

### The four local patches

All in `dist/index.js`, each marked `Pibbi patch R<n>`, plus R1's test hook
declared in `dist/index.d.ts`; `dist/index.js.map` is upstream's and does not
reflect them. R4 also rewrites the Pi delivery lines of
`skills/agent-network/SKILL.md` and `README.md`, and the skill's
`agent_request` section keeps that tool for a question that blocks work
instead of telling agents to migrate off it. R1–R3 fix one failure: Pi caches extension
modules, so an in-process subagent (pi-subagents) reuses remote-pi's module and
runs its factory with its own `pi`, which goes stale when the subagent is
disposed. Upstream then holds that stale `pi`, and the next `/remote-pi`
command (Pibbi's automatic `/remote-pi rename` included) fails with "This
extension ctx is stale…". Every subagent triggers it: factories run before an
agent's `extensions:` allowlist or `exclude_extensions` applies.

- **R1 — the session with the UI owns remote-pi.** The factory binds `_pi` and
  the pi-ask UI bridge only when no session owns them (`_pi ??= pi`).
  `session_start` takes ownership (and rebinds the bridge) when its ctx has the
  UI or nothing owns it; any other session (a subagent, which binds without a
  UI) returns before touching the owner's ctx. That session's input, model,
  thinking, agent, turn, message, tool and compaction handlers are registered
  through `onOwned` and do nothing, so its turns never reach the relay, the
  message buffer the phone syncs from, or the run state that gates mesh
  delivery. Its tools and commands still work. `_setMeshNodeForTest` is the
  test hook `test/remote-pi.test.ts` joins a stub mesh with.
- **R2 — only the owner's shutdown tears down.** A subagent's
  `session_shutdown` used to dispose the bridge and close the owner's mesh and
  relay; it is now a no-op. The owner's clears `_pi`, so a replacement session
  (`/new`, a daemon's `switch_session`) binds its own `pi` in the factory or
  in `session_start`.
- **R3 — notices tolerate a stale `pi`.** The rename, mesh-join, pairing,
  pair-code and revocation notices go through `_sendToSession`, which catches
  the throw as `_emitRelayState` already did.
- **R4 — mesh messages reach a busy agent after its next tool call.**
  Upstream holds every incoming mesh message until the receiving run ends, so
  an agent in a long run of tool calls saw none of its peers' replies until it
  stopped (Pibbi #211). Between `agent_start` and `agent_end`
  `_scheduleMeshMessageDrain` now sends each message with
  `deliverAs: "steer"`, which Pi hands over once the current tool calls
  finish; `agent_start` drains what arrived while the run was starting. While
  `agent_end` listeners unwind it keeps upstream's wait, since an older Pi
  already reports idle there and a steer would start a competing prompt. One
  loss remains: interactive Esc-abort clears Pi's steering queue, dropping a
  message steered in but not yet handed over (#214). Pi's side: `sendCustomMessage`
  in `@earendil-works/pi-coding-agent`'s `dist/core/agent-session.js` (which
  `deliverAs` does what, when `isStreaming` drops) and the steering polls in
  `@earendil-works/pi-agent-core`'s `dist/agent-loop.js`.

Upstream issues: [jacobaraujo7/remote_pi#363](https://github.com/jacobaraujo7/remote_pi/issues/363)
(R1–R3); [#342](https://github.com/jacobaraujo7/remote_pi/issues/342) and its
opt-in steering PR [#343](https://github.com/jacobaraujo7/remote_pi/pull/343)
(R4). When a release ships both fixes, drop the vendored copy: restore `remote-pi` as an
exact-pinned dependency, point the manifest back at
`./node_modules/remote-pi/dist`, remove the dependencies listed above that
nothing else needs, and keep `test/remote-pi.test.ts` against the package.

### Reproducing mesh behaviour with a throwaway peer

A peer joins the phone relay too, under the identity in `~/.pi/remote`: set
`REMOTE_PI_RELAY=http://127.0.0.1:9` so its relay connect fails and only the
local mesh is joined. `pi -p` never joins; use RPC mode in a temp cwd:

```bash
d=$(mktemp -d); mkdir -p "$d/.pi/remote-pi"; cd "$d"
echo '{"agent_name":"repro","auto_start_relay":true}' > .pi/remote-pi/config.json
{ echo '{"type":"prompt","message":"Run `sleep 30` five times, one bash call each."}'; sleep 300; } |
  REMOTE_PI_RELAY=http://127.0.0.1:9 timeout 320 pi --mode rpc --no-session --no-extensions \
    -e <repo>/vendor/remote-pi/dist/index.js --model <provider>/<small model> > events.jsonl
```

It shows up in `list_peers` as `<cwd>@repro`; `agent_send` to it and read
`events.jsonl` for the `remote-pi:mesh-message` entry against the tool calls.
`--no-extensions` drops providers that an extension adds, so pick a built-in one.

### Refreshing the snapshot

```bash
tmp=$(mktemp -d)                  # from the repo root
npm pack remote-pi@<version> --pack-destination "$tmp"
tar -xzf "$tmp"/remote-pi-<version>.tgz -C "$tmp"
rm -rf vendor/remote-pi && cp -r "$tmp"/package vendor/remote-pi
# re-apply R1–R4 above by hand (`git grep "Pibbi patch" HEAD -- vendor/remote-pi`),
# match Pibbi's dependencies to the new package.json's, then:
npm install
UPDATE_VENDOR_BASELINE=1 node --experimental-strip-types --test test/provider-agnostic.test.ts
npm test && npx tsc --noEmit && npm run smoke
```

Update the version in this section and the CHANGELOG entry in the same commit.

## Mikey O'Brien's pi-tidy-tools

- Source: <https://github.com/mikeyobrien/pi-tidy-tools> (npm
  [`@mobrienv/pi-tidy-tools`](https://www.npmjs.com/package/@mobrienv/pi-tidy-tools) 0.5.4)
- License: MIT, Copyright (c) Mikey O'Brien
- Ported into: `extensions/tool-rows.ts` and `extensions/tool-rows-lib.ts`

Pibbi's transcript is a port, not a vendored copy. Upstream is ~5,200 lines —
omp host support, `/tidy`, `pi-fff` integration, `default`/`result` modes, an
icons-off branch, imagegen — and Pibbi carries none of the branches it does not
use. What came across is the row itself: the `<icon> <reasoning>` line with its
right-aligned summary, the Nerd Font glyph set, the per-tool summary phrasing,
the elapsed-time gutter, the colorised diff, the codemode row, and the
`reasoning` schema injection. `extensions/tool-rows-lib.ts` is the pure half —
row geometry, row builders, schema helpers — so it is unit-tested without the
runtime and other extensions can print into the same column.

The MIT notice travels with the port:

```text
Copyright (c) Mikey O'Brien

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

`npm run typecheck` does not cover `extensions/tool-rows.ts`: it imports the
host's runtime values (`ToolExecutionComponent`, `createBashTool`,
`Container`, …) and a renderer cannot be mirrored as types, which is how the
rest of `extensions/` stays host-free. Pi loading the file is the gate — the
smoke starts a real Pi against the package and asserts the tools it
re-registers, their `reasoning` schema and the absence of a duplicate
registration. Its pure half, `extensions/tool-rows-lib.ts`, *is* typechecked.

## Ryan Gapac's pi-typesafe

- Source: <https://github.com/DevMortimer/pi-typesafe> (npm
  [`pi-typesafe`](https://www.npmjs.com/package/pi-typesafe) 0.9.1)
- License: MIT — full text in [`vendor/pi-typesafe/LICENSE`](vendor/pi-typesafe/LICENSE)
- Vendored into: `vendor/pi-typesafe/dist/` (the library modules only: `client`, `schema`,
  `errors`, `backends`, `batch`, `credentials`, `auth`, `usage`, with their `.d.ts`)
- Used by: `extensions/jev.ts`

Vendored rather than depended on because the package's peer ranges (`@earendil-works/pi-*`
`>=0.85.1 <1`) fail npm resolution on Pi 1.x; the copied files are unmodified. Pi's own
extension, `/typesafe` command, UI and login flow are not carried. The client's one runtime
dependency, `@typesafe-ai/sdk`, is an exact-pinned dependency (below); `typebox` comes from
Pi. To refresh: copy the listed `dist/` files and `LICENSE` from the new release and rerun
`node --experimental-strip-types --test test/jev.test.ts`.

## Matt Pocock's skills

- Source: <https://github.com/mattpocock/skills>
- License: MIT, Copyright (c) 2026 Matt Pocock — full text in [`skills/LICENSE`](skills/LICENSE)
- Vendored commit: `dc4eb4d7e5e8c7a6720fb10d7823984ad11b49bf` (2026-12-13, main after upstream v1.3.2, its latest release)
- Vendored into: `skills/`

His four maintained suites, `engineering/`, `productivity/`, `misc/` and
`in-progress/` (40 skills), are shipped verbatim: byte for byte his tree at the
commit above, so the snapshot is consistent for every Pibbi user. Upstream's
`deprecated/` suite is deliberately excluded: those workflows are dead upstream
and would only mislead the model. The commit is on main past the release
because v1.3.2 predates skills Pibbi already shipped (`perfect-docs`,
`software-factory`); the drift check still compares the release.

Pibbi changes none of his files. Its delta lives in:

- `skills/pibbi/`: Pibbi's own skills (`auto-handoff`, `catch`, `pibbi-daddy`,
  `shippediduda`, `spec-branch`, `spin-up-local`, `stop-local`) and their README.
- `prompts/`: the wrappers `to-spec`, `implement`, `implement-spec`, `retro` and
  `spec-n-ticket`, each adding Pibbi's instructions on top of his skill (the
  first four keep its description). `retro` keeps his categories and Reference
  but replaces his Steps with its `note` and `flush` modes.
- The ask-user core rule (`pibbi_user_input` in `extensions/core-rules.ts`): a
  skill's markdown question format, such as grilling's rounds, is asked as cards.

`test/prompts.test.ts` fails if a Pibbi skill or the word "Pibbi" appears in his
suite folders, or a wrapper's description drifts from its skill's.

### Refreshing the snapshot

On an upstream release, re-vendor the four suites into a fresh, empty clone
and record the new commit:

```bash
mp=$(mktemp -d)/mp-skills
git clone https://github.com/mattpocock/skills "$mp"
git -C "$mp" rev-parse HEAD                    # → CHANGELOG entry, this file
rm -rf skills/engineering skills/productivity skills/misc skills/in-progress
git -C "$mp" archive HEAD \
	skills/engineering skills/productivity skills/misc skills/in-progress |
	tar -x -C skills --strip-components=1
cp "$mp/LICENSE" skills/LICENSE
diff -r -x deprecated -x pibbi "$mp/skills" skills   # only "Only in skills: LICENSE"
npm run smoke                                  # every skill and wrapper must load
bun run typecheck && bun run test              # wrapper descriptions, no Pibbi in his folders
```

`skills/pibbi/` is untouched by the `rm -rf`. If a test flags a wrapper (a
description that changed, a renamed skill, a step it names that is gone), fix
the wrapper, never his file. Update the commit above and the CHANGELOG entry in
the same commit, so shipped skills never drift silently.

## Packages absorbed in Pibbi 2.0

Exact-pinned in `dependencies` and re-exported through `pi.extensions` from their `node_modules`
entries. Each keeps its upstream licence; the copies in `node_modules` carry the notices.

| Package | Version | Licence |
| --- | --- | --- |
| `@sting8k/pi-vcc` | 0.12.1 | MIT |
| `@tintinweb/pi-subagents` | 0.26.3 | MIT |
| `@juicesharp/rpiv-todo` | 2.16.0 | MIT |
| `@juicesharp/rpiv-config` | 2.16.0 | MIT |
| `@narumitw/pi-tui-kit` | 0.75.1 | MIT |
| `pi-btw` | 0.8.1 | MIT |
| `pi-chrome` | 0.15.57 | MIT |
| `pi-hermes-memory` | 0.11.0 | MIT |
| `pi-mcp-adapter` | 7.0.1 | MIT |
| `pi-web-access` | 0.48.0 | MIT |
| `@typesafe-ai/sdk` | 0.6.0 | MIT |
| `re2js` | 2.10.0 | MIT |
| `semver` | 7.8.6 | ISC |
| `smol-toml` | 1.9.1 | BSD-3-Clause |
| `yaml` | 2.9.1 | ISC |

Vendored from Pibbi's own tree, no upstream licence file: `vendor/pi-lsp/`, `vendor/pi-dap/`.

### Opt-in, not dependencies

- `pi-rtk-optimizer` is **not** a dependency: its peer range (`^0.80.0`) fails npm resolution on
  Pi 1.x. Install it by hand where wanted: `pi install npm:pi-rtk-optimizer`. `pi-typesafe` has
  the same problem; jev uses its vendored library instead (see above).
