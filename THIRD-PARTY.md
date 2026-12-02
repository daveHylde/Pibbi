# Third-party notices

Pibbi vendors third-party work it does not own. Everything below keeps its
original license and copyright.

## Matt Pocock's skills

- Source: <https://github.com/mattpocock/skills>
- License: MIT, Copyright (c) 2026 Matt Pocock — full text in [`skills/LICENSE`](skills/LICENSE)
- Vendored commit: `fe3b143d813e0d9f0b22531e4e4c5f239745d643` (2026-11-30, upstream v1.3.2)
- Vendored into: `skills/`

The whole maintained suite is shipped verbatim — `engineering/`,
`productivity/`, `misc/` and `in-progress/`, 40 skills — as a snapshot, so it is
consistent for every Pibbi user. Upstream's `deprecated/` suite is deliberately
excluded: those workflows are dead upstream and would only mislead the model.

Skills are copied unmodified — no edits inside a vendored skill. Pibbi's own
delta lives outside `skills/`.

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
```

Update the commit above and the CHANGELOG entry in the same commit, so shipped
skills never drift silently.
