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
  (npm [`@narumitw/pi-starship`](https://www.npmjs.com/package/@narumitw/pi-starship) 0.70.5)
- License: MIT, Copyright (c) 2026 なるみ (narumiruna) — full text in
  [`vendor/pi-starship/LICENSE`](vendor/pi-starship/LICENSE)
- Vendored commit: `4eac2e97cd6c9b4e031ebdfa19a0956af119ac52` (2026-12-21, upstream
  v0.70.5, npm published 2026-12-21)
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
four patches below are re-applied by a checked-in script.

### The four local patches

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
- **P3 — a coloured status keeps its colour** (`src/modules/render.ts`,
  `src/modules/extension-status.ts`, `dist/index.ts` and the status chunk).
  Upstream sanitizes every extension status before the module's values run,
  dropping the escapes `theme.fg` wrote, so context-nudge's yellow and red gauge
  drew in the plain module style. The render step also hands the raw statuses
  along, and the first truecolor or 256-colour foreground in a status's raw text
  becomes its style, unless the config styles that key.
- **P4 — the pull request segment asks `forge`** (`src/runtime/github-pr.ts`,
  its chunk and the runtime reference). Upstream runs `gh pr view`, which knows
  GitHub only; `forge pr view` takes the same arguments and answers for a Gitea
  repository too. Windows cannot run `forge`, a shell script, and keeps `gh.exe`.

Drop a patch as soon as an upstream release carries the same behavior: re-vendor,
then delete the edits.

### Refreshing the snapshot

On an upstream release, re-vendor the published tarball and record the new
commit in this file and a `changelog.d/` entry, in the same commit:

```bash
V=0.71.0                                   # the release to take
npm pack @narumitw/pi-starship@$V          # → narumitw-pi-starship-$V.tgz
tar -xzf narumitw-pi-starship-$V.tgz       # → package/
rm -rf vendor/pi-starship                  # the whole tree, patches included
mv package vendor/pi-starship             # keep skills/, src/, dist/, notices
node scripts/patch-starship.mjs            # re-applies P1 to P4, loud when an
                                           # anchor moved — update the script then
npm install --no-audit --no-fund           # its deps may have moved
node -e 'const fs=require("fs"),f="package-lock.json";fs.writeFileSync(f,JSON.stringify(JSON.parse(fs.readFileSync(f,"utf8")),null,"\t")+"\n")'
                                           # npm re-indents the lockfile; back to tabs
npm test && npx tsc --noEmit && npm run smoke
```

`npm run typecheck` does not cover `vendor/` — it is upstream's tree, written for
upstream's own tsconfig. What Pibbi checks is that Pi loads it: the smoke starts a
real Pi against the package and reads the footer config back from the vendored
module. Upstream dependency ranges are declared in Pibbi's root manifest; a
refresh that changes them must update it.

The recipe installs with npm because `package-lock.json` is the lockfile Pi's
`npm install` reads; `bun install` writes `bun.lock` and leaves it stale. npm 11
re-indents the lockfile with two spaces, so the `node -e` line puts the tabs
back; `test/package-lock.test.ts` fails on a space-indented lockfile.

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

### The fourteen local patches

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
- **P11 — another Pibbi extension can open the card** (`ask-user-question.ts`,
  `open-request.ts` new): the tool is `model-only`, so the wizard's own questions
  ask for it on the in-process event `pibbi:ask-user:open`. The tool's `execute`
  body is now the function both use; what it does is unchanged. The event's `signal`
  closes the card unanswered, and `RPC_PREVIEW_CHARS` moved here from `rpc-fallback.ts`.
- **P12 — a preview never drops a row of code** (`view/components/preview/markdown-content-cache.ts`):
  the fence rows are marked by the theme and dropped by that mark; upstream drops every
  row that starts with three backticks, which a wrapped line of code may do.
- **P13 — a closed card is no answer, not a no** (`tool/response-envelope.ts`):
  Esc, an outside `cancel` and a submit with nothing in it say the card was closed
  without an answer and is neither a yes nor a no. Upstream says `User declined to
  answer questions`, which a session recorded as the user's no.
- **P14 — a withdrawal closes the card with its id** (`answer-channel.ts`, `events.ts`,
  `ask-user-question.ts`, `tool/types.ts`, `tool/response-envelope.ts`,
  `view/transcript.ts`): the tool takes an optional `id` (`q17`), and an answer-channel
  payload with `withdrawn` closes the open card carrying that id, dropping what was
  chosen or typed. A payload with the id `all` closes one open card, with any id or none,
  per event. The result and the transcript line say who withdrew it and why. A
  listener may set `note` on the payload, delivered with the mail when no card takes it.
  `view/components/submit-picker.ts`, `view/transcript.ts` and `answer-channel.ts` use
  no parameter properties, so Node's type stripping loads them in tests and coverage
  counts their own lines.

A machine that also has the npm package installed keeps the npm card: Pi keeps
the first registration, and packages load in settings order. `/pibbi doctor`
reports it as a twin and names the `pi remove` line; remove it to see Pibbi's
card.

### Refreshing the snapshot

On an upstream release, re-vendor the published tarball and record the new
version in this file and a `changelog.d/` entry, in the same commit:

```bash
V=2.17.0                                                  # the release to take
npm pack @juicesharp/rpiv-ask-user-question@$V            # → juicesharp-rpiv-ask-user-question-$V.tgz
tar -xzf juicesharp-rpiv-ask-user-question-$V.tgz         # → package/
rm -rf vendor/rpiv-ask-user-question                      # the whole tree, patches included
mv package vendor/rpiv-ask-user-question                  # keep locales/, docs/, LICENSE
# re-apply P1–P14 above by hand; open-request.ts, view/option-marker.ts and view/card-band.ts are new and keep their Pibbi headers
npm install --no-audit --no-fund                          # its deps may have moved
node -e 'const fs=require("fs"),f="package-lock.json";fs.writeFileSync(f,JSON.stringify(JSON.parse(fs.readFileSync(f,"utf8")),null,"\t")+"\n")'
                                                          # npm re-indents the lockfile; back to tabs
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
  [`@lnilluv/pi-opencode-go-rotation`](https://www.npmjs.com/package/@lnilluv/pi-opencode-go-rotation) 1.6.0)
- License: MIT, Copyright (c) 2026 lnilluv — full text in
  [`vendor/pi-opencode-go-rotation/LICENSE`](vendor/pi-opencode-go-rotation/LICENSE)
- Vendored from: the published npm tarball, 1.6.0 (its built `dist/`, the only
  tree upstream publishes)
- Vendored into: `vendor/pi-opencode-go-rotation/`

Rotates OpenCode Go API keys on a 429 or a silent stream stall, and owns the
`/opencode` command that manages the keys. It has no runtime dependencies; Pibbi
registers `./vendor/pi-opencode-go-rotation/dist/index.js` in its manifest, so a
second copy in `settings.json` `packages` (the npm package or the old local path
fork) double-rotates and `/pibbi doctor` reports it as a twin.

The copy carries ten local patches to the stall watchdog — a stall is not a
key-health signal, it rotates once (or stays on a free home key) and re-arms the
turn with `Continue.` — all in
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
  [`pi-typesafe`](https://www.npmjs.com/package/pi-typesafe) 0.19.1)
- License: MIT — full text in [`vendor/pi-typesafe/LICENSE`](vendor/pi-typesafe/LICENSE)
- Vendored commit: `de89496b0806a4c2aeff4247a2749b3a89a7b2e7` (2026-12-20, upstream
  v0.19.1, npm published 2026-12-20)
- Vendored into: `vendor/pi-typesafe/dist/` (the library modules `extensions/jev.ts` imports —
  `client`, `schema`, `errors` — and everything they import: `attribution`, `atomic`, `auth`,
  `backends`, `batch`, `credentials`, `local-model`, `trace`, `usage`, `warden-s1-daemon`,
  `warden-s1-mlx-worker`, plus `warden-s1-onnx-worker`, which the daemon loads by path; each
  with its `.d.ts`)
- Used by: `extensions/jev.ts`

Vendored because the package's peer ranges (`@earendil-works/pi-*` `>=0.85.1 <1`) failed npm
resolution on Pi 1.x. Since 0.19.0 they read `<2`, so a dependency would now resolve, but its
root export lacks `safeError`, which jev uses; the copy stays until that move is worth it. The
copied files are unmodified. Pi's own extension, `/typesafe` command, UI and login flow are not
carried. The client's one runtime dependency, `@typesafe-ai/sdk`, is an exact-pinned
dependency (below); `typebox` comes from Pi. To refresh: copy the listed `dist/` files (and any
new module they import) and `LICENSE` from the new release, and rerun
`node --experimental-strip-types --test test/jev.test.ts`.

## Matt Pocock's skills

- Source: <https://github.com/mattpocock/skills>
- License: MIT, Copyright (c) 2026 Matt Pocock — full text in [`skills/LICENSE`](skills/LICENSE)
- Vendored commit: `dc4eb4d7e5e8c7a6720fb10d7823984ad11b49bf` (2026-12-13, main after upstream v1.3.2, its latest release)
- Vendored into: `skills/`

His four maintained suites, `engineering/`, `productivity/`, `misc/` and
`in-progress/` (40 skills), are shipped byte for byte as his tree has them at the
commit above, but for the patches below, so
the snapshot is consistent for every Pibbi user. Upstream's `deprecated/` suite
is deliberately excluded: those workflows are dead upstream and would only
mislead the model. The commit is on main past the release
because v1.3.2 predates skills Pibbi already shipped (`perfect-docs`,
`software-factory`); the drift check still compares the release.

Six patches change his files. One for wizard mode (`extensions/wizard/`, which replaces his generated scripts):

- `skills/engineering/wizard/`: `SKILL.md` and `openai.yaml` rewritten for wizard mode, `template.sh` deleted;
  `SKILL.md` also says when a step names the issues it applies (`applies`).
- `skills/engineering/ask-matt/SKILL.md`: its `/wizard` line.
- `skills/engineering/README.md`: its wizard line.

One for the `Implementer` agent type (`agents/Implementer.md`):

- `skills/engineering/implement-spec/SKILL.md`: the line that dispatches implementer subagents as `Implementer`.

One for harnesses with no Skill tool, Pi among them: where his text says to call
it, ours says to read and follow the named skill's `SKILL.md` by a path relative
to the naming skill, and a dispatched subagent is given the absolute path (the two
handoff skills ask for each suggested skill's name and absolute path, `wayfinder`'s
map notes for each skill's relative one, since the map is shared between machines):

- `skills/engineering/`: the `SKILL.md` of `grill-with-docs`, `implement`,
  `implement-spec`, `improve-codebase-architecture`, `retro`, `tdd`, `triage` and
  `wayfinder`.
- `skills/productivity/`: the `SKILL.md` of `grill-me` and `handoff`.
- `skills/in-progress/`: the `SKILL.md` of the `*-handoff` skill and
  `setup-ts-deep-modules`, and `chief-of-staff`, whose paths to the engineering
  skills were broken.

One for Gitea (`scripts/forge.ts`):

- `skills/engineering/setup-matt-pocock-skills/`: `SKILL.md` offers Gitea, and
  `issue-tracker-gitea.md` is added.
- `skills/engineering/to-tickets/SKILL.md`: the `forge` command for a sub-issue
  and its blockers.
- `skills/engineering/triage/AGENT-BRIEF.md`: its example command is `forge`.

One for a leaner system prompt:

- `skills/engineering/prototype/SKILL.md`: `disable-model-invocation: true`, so it
  is left out of the skill index: the user runs `/prototype`, and `wayfinder`
  reads its `SKILL.md`.
- `skills/engineering/README.md`: `prototype`'s line moved from Model-invoked to
  User-invoked.

One for dropped work, so that it is closed as not planned (a plain close
records it as completed):

- `skills/engineering/triage/`: `SKILL.md`, `AGENT-BRIEF.md` and
  `OUT-OF-SCOPE.md`, their `wontfix` closes.
- `skills/engineering/wayfinder/SKILL.md`: closing a ticket ruled out of scope.
- `skills/engineering/setup-matt-pocock-skills/issue-tracker-github.md`: its
  Close line.

One for ADR numbers, since parallel specs took the same one:

- `skills/engineering/domain-modeling/ADR-FORMAT.md`: § Numbering keeps the
  number provisional until merge, renumbers when the main branch has taken it,
  and asks a repo with ADRs to check for duplicates.

The rest of Pibbi's delta lives in:

- `skills/pibbi/`: Pibbi's own skills (`auto-handoff`, `catch`, `herr-nilsson`,
  `shippediduda`, `spec-branch`, `spin-up-local`, `stop-local`, `merge-train`) and their README.
- `prompts/`: the wrappers `to-spec`, `implement`, `implement-spec`, `retro`,
  `triage` and `spec-n-ticket`, each adding Pibbi's instructions on top of his
  skill (all but `spec-n-ticket` keep its description). `retro` keeps his categories and Reference
  but replaces his Steps with its `note` and `flush` modes.
- The ask-user core rule (`pibbi_user_input` in `extensions/core-rules.ts`): a
  skill's markdown question format, such as grilling's rounds, is asked as cards.

`test/prompts.test.ts` fails if a wrapper's description drifts from its skill's.
No Pibbi skill and no mention of Pibbi belongs in his suite folders.

### Refreshing the snapshot

On an upstream release, re-vendor the four suites into a fresh, empty clone
and record the new commit:

```bash
patched=(   # every file or folder a patch above changes
	skills/engineering/README.md
	skills/engineering/{ask-matt,grill-with-docs,implement,implement-spec}/SKILL.md
	skills/engineering/{improve-codebase-architecture,prototype,retro,tdd,triage,wayfinder}/SKILL.md
	skills/engineering/domain-modeling/ADR-FORMAT.md
	skills/engineering/setup-matt-pocock-skills/{SKILL.md,issue-tracker-gitea.md}
	skills/engineering/to-tickets/SKILL.md
	skills/engineering/triage/AGENT-BRIEF.md
	skills/engineering/wizard
	skills/productivity/{grill-me,handoff}/SKILL.md
	skills/in-progress/{chief-of-staff,*-handoff,setup-ts-deep-modules}/SKILL.md
)
mp=$(mktemp -d)/mp-skills
git clone https://github.com/mattpocock/skills "$mp"
git -C "$mp" rev-parse HEAD                    # → changelog.d/ entry, this file
rm -rf skills/engineering skills/productivity skills/misc skills/in-progress
git -C "$mp" archive HEAD \
	skills/engineering skills/productivity skills/misc skills/in-progress |
	tar -x -C skills --strip-components=1
cp "$mp/LICENSE" skills/LICENSE
git -C "$mp" diff <old commit> HEAD -- "${patched[@]}"   # upstream's changes to the patched files: fold them in by hand
git checkout -- "${patched[@]}"
rm -f skills/engineering/wizard/template.sh
diff -r -x deprecated -x pibbi "$mp/skills" skills   # only LICENSE and the patched files
npm run smoke                                  # every skill and wrapper must load
bun run typecheck && bun run test              # wrapper descriptions, links and SKILL.md paths
grep -rniE 'skill\s+tool' skills --include='*.md'  # must print nothing
```

`skills/pibbi/` is untouched by the `rm -rf`. If a test flags a wrapper (a
description that changed, a renamed skill, a step it names that is gone), fix
the wrapper, never his file. `test/skill-refs.test.ts` fails on a `SKILL.md`
path that no longer resolves. For that, or a Skill tool mention the grep finds,
patch his file the same way and add it to `patched` and the list above.
Update the commit above and add a `changelog.d/` entry in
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
| `@narumitw/pi-tui-kit` | 0.78.0 | MIT |
| `pi-btw` | 0.8.1 | MIT |
| `pi-chrome` | 0.15.57 | MIT |
| `pi-hermes-memory` | 0.11.0 | MIT |
| `pi-mcp-adapter` | 7.0.1 | MIT |
| `pi-web-access` | 0.48.0 | MIT |
| `@typesafe-ai/sdk` | 0.7.0 | MIT |
| `re2js` | 2.10.0 | MIT |
| `semver` | 7.8.6 | ISC |
| `smol-toml` | 1.9.1 | BSD-3-Clause |
| `yaml` | 2.9.1 | ISC |

Vendored from Pibbi's own tree, no upstream licence file: `vendor/pi-lsp/`, `vendor/pi-dap/`.
`vendor/pi-lsp/index.ts` records Pibbi's `lsp-diagnostics` guard event when it appends diagnostics
(`recordGuard` from `extensions/usage-stats.ts`, #606).

### Opt-in, not dependencies

- `pi-rtk-optimizer` is **not** a dependency: its peer range (`^0.80.0`) fails npm resolution on
  Pi 1.x. Install it by hand where wanted: `pi install npm:pi-rtk-optimizer`. `pi-typesafe` has
  the same problem; jev uses its vendored library instead (see above).
