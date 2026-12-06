# Third-party notices

Pibbi vendors third-party work it does not own. Everything below keeps its
original license and copyright.

## Eli Dickinson's pi-claude-bridge

- Source: <https://github.com/elidickinson/pi-claude-bridge>
- License: MIT, Copyright (c) Eli Dickinson — full text in
  [`vendor/pi-claude-bridge/LICENSE`](vendor/pi-claude-bridge/LICENSE)
- Vendored commit: `bc46bc86459a00a93d9486d5d2626d64345af0c0` (2026-11-30, upstream v0.13.2)
- Vendored into: `vendor/pi-claude-bridge/`

The bridge is what makes Claude models run on a member's own Claude
subscription: it drives Claude Code as the provider. Pibbi ships it as upstream
publishes it — `src/`, `package.json`, `README.md`, `LICENSE` and `assets/`, the
lot that npm would publish — and declares its three runtime dependencies
(`@anthropic-ai/claude-agent-sdk`, `@modelcontextprotocol/sdk`, `cc-session-io`)
in the root manifest, so Pi installs them with the package and the vendored
imports resolve from the package's own `node_modules`. Upstream's `tests/`,
`diag/` and `askclaude/` are not part of the published package and are not
vendored.

No fork: the upstream repository is untouched, and Pibbi tracks a commit.

### The three local patches

#### 1. Extra Usage notice off by default

Upstream 0.13.2 warns "Claude Code request billed to Extra Usage" whenever a
request is billed to overage without a rejected plan window, and blames the
system prompt for looking like a third-party app. Through the bridge that is the
normal case, not a finding — pi always drives Claude Code — so Pibbi defaults the
notice off. Upstream has no setting for it yet (issue
[#286](https://github.com/elidickinson/pi-claude-bridge/issues/286) is open), so
the vendored copy adds the smallest one that upstream could adopt verbatim:

- `src/config.ts`: a `provider.warnings.extraUsage` field, documented as
  Pibbi's patch.
- `src/index.ts`: `&& providerSettings.warnings?.extraUsage === true` on the
  `piUI?.notify(… )` call, so the notice shows only when the user asks for it.
  `~/.pi/agent/claude-bridge.json` → `{"provider":{"warnings":{"extraUsage":true}}}`
  turns it back on.

The "rate limit reached — requests are now billed to Extra Usage" notice is
untouched: it means real money against the plan limit.

Drop the patch as soon as an upstream release carries the knob: re-vendor, then
delete the two edits. `npm run smoke` fails if a refresh loses the patch without
saying so, and the CHANGELOG records every refresh and every patch change.

#### 2. The bridge runs pi's payload hook

Pi's contract says a custom `streamSimple` must call `options.onPayload` before
sending and use any replacement it returns. Upstream never calls it, so
`before_provider_request` handlers (Pibbi's slim: schema trims, compact memory
policy, chrome primer drop) do nothing under the bridge.

- `src/payload-hook.ts` (new): `applyPayloadHook` hands the hook an
  Anthropic-shaped stand-in (`{ model, system, tools[].input_schema }`, tool
  schemas cloned) and maps its edits back to the system prompt and tool list.
- `src/index.ts`: the fresh-query path awaits `applyPayloadHook` before it
  hashes the prompt and builds the MCP servers.

Covered by `test/bridge-payload.test.ts` and a slim-compose test; `npm run
smoke` fails if a refresh drops the call. Offer it upstream; drop it once a
release calls `onPayload` itself.

#### 3. Rate-limit usage warning off by default

Upstream notifies "Claude rate limit warning: N% used" each time plan usage
crosses another 5% past Claude Code's warning threshold. It is noise in daily
use, so Pibbi defaults it off with a sibling of patch 1's knob:

- `src/config.ts`: a `provider.warnings.rateLimit` field.
- `src/index.ts`: `&& providerSettings.warnings?.rateLimit === true` on the
  `allowed_warning` notify. `{"provider":{"warnings":{"rateLimit":true}}}` in
  `~/.pi/agent/claude-bridge.json` turns it back on.

The "rate limit reached" notice is untouched. `npm run smoke` fails if a refresh
loses the gate. Drop it with patch 1 once upstream ships warning settings.

### Refreshing the snapshot

On an upstream release, re-vendor the published tree and record the new commit
in this file and the CHANGELOG entry, in the same commit:

```bash
git clone https://github.com/elidickinson/pi-claude-bridge /tmp/pi-claude-bridge
git -C /tmp/pi-claude-bridge rev-parse HEAD        # → CHANGELOG entry, this file
rm -rf vendor/pi-claude-bridge
mkdir -p vendor/pi-claude-bridge
cd /tmp/pi-claude-bridge && git archive HEAD src assets README.md LICENSE package.json |
	tar -x -C "$OLDPWD/vendor/pi-claude-bridge"
cd "$OLDPWD"                                      # re-apply the patches above
npm install --no-audit --no-fund                   # its deps may have moved
npm test && npm run smoke
```

`npm run typecheck` does not cover `vendor/` — it is upstream's tree, written for
upstream's own `tsconfig.json`. What Pibbi checks is that Pi loads it: the smoke
starts a real Pi against the package, so a re-applied patch that does not parse
or import fails there, and a gate that went missing fails the explicit patch
check.

Upstream dependency ranges are declared in Pibbi's root manifest; a refresh that
changes them must update it, so `pi install` keeps installing what the vendored
copy imports.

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

### The four local patches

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
  `submit-picker.ts`, `view/components/preview/preview-layout-decider.ts`).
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
  spells out every key twice over. Pibbi renders the description on the live row
  only, one plain tab line, telegraphic hint copy, no closing border (the dock's
  rule ends the band), no residual spacer under the footer, no notes-affordance
  row under the preview, and a preview box that fills the column instead of
  hugging its content. The height-equalising machinery those two removed rows fed
  (`getBodyHeight`, `TabContentStrategy.bodyHeight`, `TabComponents.bodyHeights`)
  went with them, so `blockHeight` is exactly `renderBlock(...).length`.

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
# re-apply P1–P4 above by hand; view/option-marker.ts and view/card-band.ts are new and keep their Pibbi headers
npm install --no-audit --no-fund                          # its deps may have moved
npm test && npx tsc --noEmit && npm run smoke
```

`npm run typecheck` does not cover `vendor/` — it is upstream's tree, written for
upstream's own tsconfig, and it typechecks against the pi-tui typings of the
release it was published with. What Pibbi checks is that the patches survive:
`test/ask-user.test.ts` asserts the band geometry at several widths, the
padding and edge-to-edge rules `frameBand()` draws, and the plain-digit markers;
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
- Vendored commit: `fe3b143d813e0d9f0b22531e4e4c5f239745d643` (2026-11-30, upstream v1.3.2)
- Vendored into: `skills/`

The whole maintained suite is shipped verbatim (apart from shortened
`description`s, below) — `engineering/`,
`productivity/`, `misc/` and `in-progress/`, 40 skills — as a snapshot, so it is
consistent for every Pibbi user. Upstream's `deprecated/` suite is deliberately
excluded: those workflows are dead upstream and would only mislead the model.

Skill bodies are copied unmodified. Pibbi's one edit inside `skills/` is
frontmatter `description`s shortened to fit the skill index's 120-character clip
(`test/prompts.test.ts` fails on any that would lose its trigger), plus the
rule's note in `writing-for-agents/SKILL-MECHANICS.md`. Pibbi's own skills
(`auto-handoff`, `autoship`, `catch`, `spec-branch`,
`context7-mcp`) sit beside them; the rest of its delta lives outside `skills/`.

### Refreshing the snapshot

On an upstream release, re-vendor the maintained suites and record the new
commit:

```bash
git clone https://github.com/mattpocock/skills /tmp/mp-skills
git -C /tmp/mp-skills rev-parse HEAD          # → CHANGELOG entry, this file
rm -rf skills/engineering skills/productivity skills/misc skills/in-progress
git -C /tmp/mp-skills archive HEAD \
	skills/engineering skills/productivity skills/misc skills/in-progress |
	tar -x -C skills --strip-components=1
cp /tmp/mp-skills/LICENSE skills/LICENSE
npm run smoke                                  # every vendored skill must load
npm test                                       # re-shorten descriptions it flags
```

Re-vendoring restores upstream's long descriptions: reapply the shortened ones
(`git diff` against the previous snapshot shows them) and keep each
`prompts/<skill>.md` description equal to its skill's.

Update the commit above and the CHANGELOG entry in the same commit, so shipped
skills never drift silently.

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
| `cc-session-io` | 0.4.1 | MIT |
| `pi-btw` | 0.8.1 | MIT |
| `pi-chrome` | 0.15.57 | MIT |
| `pi-hermes-memory` | 0.11.0 | MIT |
| `pi-mcp-adapter` | 7.0.1 | MIT |
| `pi-web-access` | 0.48.0 | MIT |
| `remote-pi` | 0.7.0 | MIT |
| `@typesafe-ai/sdk` | 0.6.0 | MIT |
| `@anthropic-ai/claude-agent-sdk` | 0.3.321 | Anthropic terms (`SEE LICENSE IN README.md`) |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT |
| `re2js` | 2.10.0 | MIT |
| `semver` | 7.8.6 | ISC |
| `smol-toml` | 1.9.1 | BSD-3-Clause |
| `yaml` | 2.9.1 | ISC |

Vendored from Pibbi's own tree, no upstream licence file: `vendor/pi-lsp/`, `vendor/pi-dap/`.

### Opt-in, not dependencies

- `pi-rtk-optimizer` is **not** a dependency: its peer range (`^0.80.0`) fails npm resolution on
  Pi 1.x. Install it by hand where wanted: `pi install npm:pi-rtk-optimizer`. `pi-typesafe` has
  the same problem; jev uses its vendored library instead (see above).
